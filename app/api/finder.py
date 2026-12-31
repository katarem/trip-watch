"""Buscador de rutas del mapa: direcciones, búsquedas (en segundo plano, se consultan por sondeo) y «Vigilar»."""
from __future__ import annotations

import json
import math
from datetime import date, timedelta

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from .. import db, finder, geo, geocode, kinds, party, trips
from .deps import Invalid, current_user, own_channel_ids
from .trips import route_name, trip_view
from .watches import parse_dates, parse_number

router = APIRouter()

LABEL_MAX = 80


def _geocoded(call, *args):
    try:
        return call(*args)
    except geocode.GeocodeError as exc:
        raise Invalid(str(exc), status=503) from exc


@router.get("/geocode")
def geocode_search(q: str = ""):
    """Direcciones y sitios que encajan con un texto (se envía a Nominatim, de OpenStreetMap)."""
    return {"places": _geocoded(geocode.search, q)}


@router.get("/geocode/reverse")
def geocode_reverse(lat: float, lon: float):
    """El nombre de un punto tocado en el mapa."""
    if not _on_earth(lat, lon):
        raise Invalid("Ese punto no está en el mapa.")
    return {"place": _geocoded(geocode.reverse, lat, lon)}


def _on_earth(lat: float, lon: float) -> bool:
    return math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180


class PointIn(BaseModel):
    label: str = ""
    lat: float
    lon: float


class SearchIn(BaseModel):
    model_config = {"populate_by_name": True}
    start: PointIn | None = Field(default=None, alias="from")
    end: PointIn | None = Field(default=None, alias="to")
    #: Transportes que se admiten; vacío = todos.
    kinds: list[str] = []
    date_from: str | None = None
    date_to: str | None = None
    one_way: bool = False
    min_nights: int | str | None = None
    max_nights: int | str | None = None
    party: dict | None = None


def parse_search(body: SearchIn) -> finder.Query:
    errors: list[str] = []

    def point(raw: PointIn | None, what: str) -> geo.Point | None:
        if raw is None or not _on_earth(raw.lat, raw.lon):
            errors.append(f"Elige {what} en el mapa o escribiendo un sitio.")
            return None
        label = " ".join(raw.label.split())[:LABEL_MAX] or f"{raw.lat:.4f}, {raw.lon:.4f}"
        return geo.Point(label, raw.lat, raw.lon)

    def nights(value, label: str, default: int) -> int:
        text = str(value if value is not None else "").strip()
        if not text:
            return default
        if not text.isdigit() or not 1 <= int(text) <= trips.MAX_NIGHTS:
            errors.append(f"{label} deben ser un número entero entre 1 y {trips.MAX_NIGHTS}.")
            return default
        return int(text)

    start, end = point(body.start, "desde dónde sales"), point(body.end, "a dónde vas")
    known = {k.key for k in kinds.transports()}
    if any(k not in known for k in body.kinds):
        errors.append("Tipo de transporte desconocido.")
    raw_from, raw_to = parse_dates(body.date_from, body.date_to, errors)
    today = trips.local_now(db.get_settings()).date()
    lo = date.fromisoformat(raw_from) if raw_from else today + timedelta(days=1)
    hi = date.fromisoformat(raw_to) if raw_to else lo + timedelta(days=30)
    if hi < today:
        errors.append("Las fechas ya han pasado.")
    lo = max(lo, today)
    if (hi - lo).days + 1 > finder.MAX_WINDOW:
        errors.append(f"Busca en una ventana de {finder.MAX_WINDOW} días como mucho.")
    n_min = n_max = 1
    if not body.one_way:
        n_min = nights(body.min_nights, "Las noches mínimas", 1)
        n_max = nights(body.max_nights, "Las noches máximas", n_min)
        if n_min > n_max:
            errors.append("Las noches mínimas no pueden ser más que las máximas.")
    group = party.parse(body.party, errors)
    if group.vehicle:
        errors.append("Para llevar coche o moto, crea el viaje a mano.")
    if errors:
        raise Invalid(errors)
    return finder.Query(start, end, lo, hi, group, tuple(dict.fromkeys(body.kinds)), body.one_way, n_min, n_max)


def own_search(sid: str, user: dict) -> finder.Search:
    search = finder.get(user["id"], sid)
    if search is None:
        raise Invalid("La búsqueda ha caducado: repítela.", status=404)
    return search


@router.post("/route-search", status_code=202)
def start_search(body: SearchIn, user: dict = Depends(current_user)):
    """Empieza a buscar (cancela la búsqueda anterior del usuario). Se sigue con `GET /route-search/{id}`."""
    return {"search": finder.start(user["id"], parse_search(body)).view()}


@router.get("/route-search/{sid}")
def get_search(sid: str, user: dict = Depends(current_user)):
    return {"search": own_search(sid, user).view()}


@router.delete("/route-search/{sid}", status_code=204)
def cancel_search(sid: str, user: dict = Depends(current_user)):
    own_search(sid, user).cancel()
    return Response(status_code=204)


class WatchIn(BaseModel):
    """«Vigilar» un resultado: las reglas del viaje. El precio máximo es de puerta a puerta, con los accesos."""
    result: str
    name: str = ""
    max_total: float | str | None = None
    max_per_person: float | str | None = None
    discount_pct: float | str | None = None
    #: null = todos los canales activos del usuario.
    channel_ids: list[int] | None = None


@router.post("/route-search/{sid}/trips", status_code=201)
def watch_result(sid: str, body: WatchIn, user: dict = Depends(current_user)):
    """Crea un viaje con la ruta de un resultado, con las webs que la operan y los precios ya encontrados."""
    search = own_search(sid, user)
    option = search.offered.get(body.result)
    if option is None:
        raise Invalid("Ese resultado ya no está disponible: repite la búsqueda.", status=404)
    errors: list[str] = []
    max_total = parse_number(body.max_total, "El precio total máximo", errors)
    per_person = parse_number(body.max_per_person, "El precio máximo por persona", errors)
    discount = parse_number(body.discount_pct, "El descuento", errors, default=30.0, lo=-1.0, hi=95.0)
    if errors:
        raise Invalid(errors)
    q = search.query
    route = json.dumps({"from": q.start.view(), "to": q.end.view()}, ensure_ascii=False)
    channel_ids = own_channel_ids(user, body.channel_ids) if body.channel_ids is not None else None
    stamp = trips.local_now(db.get_settings()).isoformat(timespec="seconds")
    legs = search.trip_legs(option, stamp)
    with db.connect() as con:
        if channel_ids is None:
            channel_ids = [c["id"] for c in db.list_channels(con, user["id"], only_enabled=True)]
        tid = db.create_trip(con, user["id"], {
            "name": body.name.strip()[:200] or route_name(route, not q.one_way), "min_nights": q.min_nights,
            "max_nights": q.max_nights, "date_from": q.date_from.isoformat(), "date_to": q.date_to.isoformat(),
            "max_total": max_total, "max_per_person": per_person, "discount_pct": discount,
            "party": q.party.to_json(), "enabled": True, "route": route, **legs})
        db.set_trip_channels(con, tid, channel_ids)
        saved = db.trip_legs(con, tid)
        search.save_prices(con, saved, stamp)
        return {"trip": trip_view(db.get_trip(con, tid), saved)}
