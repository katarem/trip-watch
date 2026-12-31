"""Viajes: poseen sus tramos (ida, vuelta y estancia, cada uno opcional) y los juntan en un precio total por fecha y
noches.

No consultan ninguna web: usan la última comprobación de cada tramo. Para cada fecha de ida `d` y cada
número de noches `n` permitido, total = transporte de ida más barato del día `d` + vuelta más barata del día `d + n`
+ alojamiento más barato con entrada `d` y `n` noches (en euros, entre todas las webs activas de cada tramo y para
todos los viajeros). Un viaje de solo ida no tiene noches (salvo que lleve estancia); uno de solo estancia, sin
transporte, va por fecha de entrada.

Un viaje del buscador del mapa (`trips.route`, 3.1) va de un punto a otro: cada sentido son uno o dos billetes (`chain`)
y su total incluye los accesos estimados (`way_by_day`, `app/geo.py`).

En cada ronda que comprueba alguno de sus tramos se guarda en `trip_quotes` la combinación más barata de
cada fecha de ida, y se aplican las reglas de aviso del viaje sobre el total: fijo (≤ `max_total`, o ≤
`max_per_person` por viajero) o relativo (≥ `discount_pct` % por debajo de la mediana histórica de esos totales).
Para no inundar los canales, solo se avisa de las `TOP_DEALS` fechas de ida más baratas que cumplen una regla, y de
cada una una sola vez (salvo que baje más).
"""
from __future__ import annotations

import json
import logging
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from . import db, fmt, geo, notify, party, places, stays
from .providers import link_for, ordered, stay_link_for

log = logging.getLogger("trips")

#: Precios de un tramo más antiguos que esto no cuentan (p. ej. una web que ha dejado de responder).
STALE_DAYS = 3
#: Fechas de ida de las que se avisa como mucho en cada ronda (las más baratas).
TOP_DEALS = 5
MAX_NIGHTS = 60


def local_now(settings: dict) -> datetime:
    """Hora local de Ajustes sin zona (como se guardan las fechas de comprobación)."""
    try:
        tz = ZoneInfo(settings["timezone"])
    except Exception:  # noqa: BLE001
        tz = ZoneInfo("UTC")
    return datetime.now(tz).replace(tzinfo=None)


def leg_window(trip: dict, role: str) -> tuple[date | None, date | None]:
    """Fechas que le interesan a un tramo: la ventana de ida del viaje y, en la vuelta, esa ventana más las noches. El
    segundo billete de una ruta puede salir hasta dos días después que el primero (llegadas de madrugada)."""
    lo = date.fromisoformat(trip["date_from"]) if trip.get("date_from") else None
    hi = date.fromisoformat(trip["date_to"]) if trip.get("date_to") else None
    if role in ("return", "return2"):
        lo = lo and lo + timedelta(days=trip["min_nights"])
        hi = hi and hi + timedelta(days=trip["max_nights"])
    if role in ("outbound2", "return2"):
        hi = hi and hi + timedelta(days=2)
    return lo, hi


def rows_by_day(con, settings: dict, watch: dict, now: datetime) -> dict[str, list[dict]]:
    """Todos los precios de cada día (fecha ISO → filas de `prices`, la más barata primero) en la última comprobación
    de cada web activa de la vigilancia, si es reciente. Cada fila lleva `provider`, `link` y `route`."""
    since = (now - timedelta(days=STALE_DAYS)).isoformat(timespec="seconds")
    today = now.date().isoformat()
    out: dict[str, list[dict]] = {}
    for key in ordered(watch["providers"]):
        if not watch["coverage"][key]["active"]:
            continue
        for r in db.latest_snapshot(con, watch["id"], key):
            if r["checked_at"] < since or r["flight_date"] < today:
                continue
            o, d = r["origin"] or watch["origin"], r["destination"] or watch["destination"]
            out.setdefault(r["flight_date"], []).append({
                **r, "provider": key, "link": link_for(key, o, d, fmt.to_date(r["flight_date"])),
                "route": places.route_label(o, d, watch["kind"])
                if (o, d) != (watch["origin"], watch["destination"]) else None})
    for rows in out.values():
        rows.sort(key=lambda r: r["price"])  # estable: a igual precio, el orden de las webs
    return out


def legs_by_day(con, settings: dict, watch: dict, now: datetime) -> dict[str, dict]:
    """Trayecto más barato de cada día (ver `rows_by_day`)."""
    return {day: rows[0] for day, rows in rows_by_day(con, settings, watch, now).items()}


# ------------------------------------------------------------- rutas (buscador del mapa)
#: Sentido del viaje → papeles de sus billetes, en orden.
WAY_ROLES = {"outbound": ("outbound", "outbound2"), "return": ("return", "return2")}
#: Espera máxima en una conexión (además del margen) y duración máxima de dos billetes de los que no se saben las horas.
MAX_WAIT, MAX_LINKED = 12 * 60, 16 * 60
SEPARATE_TICKETS = "Billetes independientes: si pierdes un enlace, el siguiente no se recupera."


def way_legs(legs: dict[str, dict], direction: str) -> list[dict]:
    """Los tramos de un sentido, en orden: uno, o dos si la ruta lleva transbordo."""
    return [legs[r] for r in WAY_ROLES[direction] if r in legs]


def route_points(trip: dict) -> tuple[geo.Point, geo.Point] | None:
    """Los dos puntos del mapa del viaje (None si se hizo a mano)."""
    if not trip.get("route"):
        return None
    raw = json.loads(trip["route"])
    return geo.Point(**raw["from"]), geo.Point(**raw["to"])


def way_of(trip: dict, legs: dict[str, dict], direction: str) -> geo.Way | None:
    """Accesos, traslado y márgenes de un sentido del viaje (None si se hizo a mano o no tiene ese sentido)."""
    points, ws = route_points(trip), way_legs(legs, direction)
    if not points or not ws:
        return None
    start, end = points if direction == "outbound" else points[::-1]
    return geo.way(start, [(w["kind"], w["origin"], w["destination"]) for w in ws], end,
                   party.load(trip.get("party")).seats)


def chain(first: dict[str, list[dict]], second: dict[str, list[dict]], margin: int, linked: int,
          arrival=lambda _row: None, ride: int = 0) -> dict[str, list[dict]]:
    """Enlaza dos billetes independientes: día de salida del primero → parejas posibles, la más barata primero.

    Se miran todas las webs de cada día, porque la más barata puede no llegar al enlace. Con la llegada del primero y la
    salida del segundo, el hueco debe ser de `margin` a `margin` + `MAX_WAIT` minutos (`confirmed`). Si falta alguna, el
    enlace queda sin confirmar, pero nunca contradice las horas que sí se saben: `arrival(fila)` estima la llegada del
    primero a partir de su salida y `ride` son los minutos que dura (nadie llega antes de medianoche más eso). Sin
    ninguna hora, los del mismo día si caben (`linked`: minutos estimados de todo)."""
    out: dict[str, list[dict]] = {}
    for day, rows in first.items():
        midnight = datetime.fromisoformat(day)
        pairs = []
        for a in rows:
            known = datetime.fromisoformat(a["arrives_at"]) if a.get("arrives_at") else None
            lands = known or arrival(a)
            ready = lands and lands + timedelta(minutes=margin)  # lo antes que puede salir el segundo
            for offset in (0, 1):
                on = ((lands or midnight).date() + timedelta(days=offset)).isoformat()
                for b in second.get(on, ()):
                    leaves = datetime.fromisoformat(b["departs_at"]) if b.get("departs_at") else None
                    connection = {"confirmed": False, "wait": None}
                    if ready and leaves:
                        wait = round((leaves - lands).total_seconds() / 60)
                        if not margin <= wait <= margin + MAX_WAIT:
                            continue
                        connection = {"confirmed": known is not None, "wait": wait}
                    elif linked > MAX_LINKED or on != (ready or midnight).date().isoformat():
                        continue
                    elif leaves and leaves < midnight + timedelta(minutes=ride + margin):
                        continue
                    pairs.append({**a, "price": round(a["price"] + b["price"], 2), "segments": [a, b],
                                  "connection": connection, "link": None, "route": None,
                                  "arrives_at": b.get("arrives_at"),
                                  "estimated": bool(a.get("estimated") or b.get("estimated"))})
        if pairs:
            # A igual precio, antes una conexión confirmada que una sin confirmar.
            out[day] = sorted(pairs, key=lambda p: (p["price"], not p["connection"]["confirmed"]))
    return out


def way_by_day(con, settings: dict, trip: dict, legs: dict[str, dict], direction: str,
               now: datetime) -> dict[str, dict] | None:
    """Lo más barato de cada día en un sentido del viaje: un billete, o los dos de una ruta con transbordo (la fila
    lleva entonces `segments` y `connection`). En un viaje del mapa, `access` es el coste estimado de los accesos, que
    se suma al total aparte de los billetes. None si el viaje no tiene ese sentido."""
    ws = way_legs(legs, direction)
    if not ws:
        return None
    way = way_of(trip, legs, direction)
    if len(ws) == 1:
        best = legs_by_day(con, settings, ws[0], now)
    elif way is None:
        return {}
    else:
        first, second = (rows_by_day(con, settings, w, now) for w in ws)
        best = {day: rows[0] for day, rows in chain(first, second, way.margin, way.linked(), way.arrival,
                                                          way.ride(0)[0]).items()}
    if way:
        for r in best.values():
            r["access"] = way.cost
    return best


def stays_by_combo(con, settings: dict, trip: dict, watch: dict, now: datetime) -> dict[tuple[str, int], dict]:
    """Alojamiento más barato de cada combinación ((entrada ISO, noches) → fila de `prices`) entre las webs activas
    de la estancia, consultado hace menos de `STALE_DAYS`. Cada fila lleva `provider`, `link` y `offer`."""
    since = (now - timedelta(days=STALE_DAYS)).isoformat(timespec="seconds")
    today = now.date().isoformat()
    group, rooms = party.load(trip.get("party")), stays.load(watch.get("filters")).rooms
    best: dict[tuple[str, int], dict] = {}
    for key in ordered(watch["providers"]):
        if not watch["coverage"][key]["active"]:
            continue
        for r in db.latest_stays(con, watch["id"], key, since):
            k = (r["flight_date"], r["nights"])
            if r["flight_date"] >= today and (k not in best or r["price"] < best[k]["price"]):
                best[k] = {**r, "provider": key}
    for (day, n), r in best.items():
        r["link"] = (r["offer"] or {}).get("url") or stay_link_for(r["provider"], watch["destination"],
                                                                   fmt.to_date(day), n, group, rooms)
        r["route"] = None
    return best


def combinations(trip: dict, out_legs: dict[str, dict] | None, ret_legs: dict[str, dict] | None, today: date,
                 stay_legs: dict[tuple[str, int], dict] | None = None) -> list[dict]:
    """Combinaciones de un viaje, en orden de ida y noches. Cada tramo que el viaje no tiene llega como None; uno que
    tiene pero aún sin precios, vacío ({}: sin combinaciones).

    - Solo ida (sin vuelta ni estancia): una combinación por fecha de ida, sin noches.
    - Con vuelta y/o estancia: cada fecha de ida × noches con precio en todos sus tramos (vuelta el día `d + n`,
      alojamiento con entrada `d` y `n` noches).
    - Solo estancia (`out_legs` None): cada entrada × noches con alojamiento; `out_date` es la entrada.
    """
    lo = max(today.isoformat(), trip["date_from"] or "")
    hi = trip["date_to"]
    nights = range(trip["min_nights"], trip["max_nights"] + 1)
    out = []

    def add(day, n, o, r, st):
        total = sum(x["price"] + (x.get("access") or 0) for x in (o, r, st) if x)
        back = (date.fromisoformat(day) + timedelta(days=n)).isoformat() if n else None
        out.append({"out_date": day, "ret_date": back, "nights": n, "total": round(total, 2), "out": o, "ret": r,
                    "stay": st})

    if out_legs is None:
        for day, n in sorted(stay_legs or {}):
            if lo <= day and not (hi and day > hi) and n in nights:
                add(day, n, None, None, stay_legs[(day, n)])
        return out
    for day in sorted(out_legs):
        if day < lo or (hi and day > hi):
            continue
        o = out_legs[day]
        if ret_legs is None and stay_legs is None:
            add(day, None, o, None, None)
            continue
        start = date.fromisoformat(day)
        for n in nights:
            back = (start + timedelta(days=n)).isoformat()
            if ret_legs is not None and back not in ret_legs:
                continue
            if stay_legs is not None and (day, n) not in stay_legs:
                continue
            add(day, n, o, ret_legs[back] if ret_legs is not None else None,
                stay_legs[(day, n)] if stay_legs is not None else None)
    return out


def best_per_day(combos: list[dict]) -> list[dict]:
    """La combinación más barata de cada fecha de ida (a igual precio, la de menos noches), por fecha."""
    best: dict[str, dict] = {}
    for c in combos:
        cur = best.get(c["out_date"])
        if cur is None or c["total"] < cur["total"]:
            best[c["out_date"]] = c
    return [best[d] for d in sorted(best)]


def deal_reason(trip: dict, total: float, base: float | None) -> str | None:
    """'fixed' si el total baja del máximo (o del máximo por viajero), 'relative' si baja X % de lo habitual."""
    if trip["max_total"] is not None and total <= trip["max_total"]:
        return "fixed"
    per_person = trip.get("max_per_person")
    if per_person is not None and total / party.load(trip.get("party")).size <= per_person:
        return "fixed"
    if base is not None and total <= base * (1 - trip["discount_pct"] / 100):
        return "relative"
    return None


def options(con, settings: dict, trip: dict, now: datetime, legs: dict[str, dict] | None = None) -> list[dict]:
    """Combinaciones del viaje con los precios actuales de sus tramos (`db.trip_legs`)."""
    legs = db.trip_legs(con, trip["id"]) if legs is None else legs
    return combinations(
        trip, way_by_day(con, settings, trip, legs, "outbound", now), way_by_day(con, settings, trip, legs, "return", now),
        now.date(), stays_by_combo(con, settings, trip, legs["stay"], now) if "stay" in legs else None)


def evaluate(trip: dict, settings: dict, now: datetime, channels: list[dict]) -> list[str]:
    """Guarda el histórico del viaje y avisa de sus chollos nuevos. Devuelve los errores de envío."""
    stamp = now.isoformat(timespec="seconds")
    with db.connect() as con:
        legs = db.trip_legs(con, trip["id"])
        best = best_per_day(options(con, settings, trip, now, legs))
        if not best:
            return []
        base = db.trip_baseline(con, trip["id"], f"{now.date().isoformat()}T00:00:00", int(settings["min_samples"]))
        db.insert_trip_quotes(con, trip["id"], stamp, best)
        deals = sorted((q for q in best if deal_reason(trip, q["total"], base)),
                       key=lambda q: (q["total"], q["out_date"]))[:TOP_DEALS]
        new = [q for q in deals if not db.trip_already_alerted(con, trip["id"], q["out_date"], q["total"])]
    if not new:
        return []
    chans = [c for c in channels if c["id"] in trip["channel_ids"]]
    if not chans:  # sin marcar como avisados: se reenviarán cuando asigne algún canal
        log.info("Hay chollos en el viaje «%s» pero no tiene canales de aviso activos", trip["name"])
        return []
    totals = {date.fromisoformat(q["out_date"]): q["total"] for q in best}
    sent, errors = notify.send_trip_deals(chans, trip, legs, new, base, settings.get("panel_url", ""), totals)
    if sent:
        with db.connect() as con:
            db.add_trip_alerts(con, trip["id"], new, stamp)
    return errors
