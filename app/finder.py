"""Buscador de rutas del mapa (3.1): de un punto a otro sin saber de aeropuertos ni estaciones.

De dos puntos saca los lugares cercanos de cada transporte, pregunta a cada web qué trayectos opera (`coverage.check`,
con su caché), monta las rutas posibles —directas o con **un** transbordo en una ciudad de `HUBS`, siempre con billetes
independientes— y pide precio a las mejores con los mismos proveedores que las rondas (`checker.fetch_routes`). Con eso
elige tres: la más barata, la más rápida y la más equilibrada (`pick`), contando los accesos estimados (`app/geo.py`).

Una búsqueda vive en memoria (hay un único proceso) y el panel la consulta por sondeo: en el móvil la pantalla se
bloquea y una conexión larga se corta. Cada usuario tiene una; empezar otra cancela la anterior. Ninguna web recibe más
de `COVERAGE_REQUESTS` + `PRICE_REQUESTS` peticiones por búsqueda (`Budget`), siempre por su turno (`slot()`), así que
nunca coincide con las de una ronda. Los puntos buscados no se escriben en el log.
"""
from __future__ import annotations

import hashlib
import logging
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

from . import checker, coverage, db, fmt, geo, kinds, places, trips
from .party import Party
from .providers import BUDGET, PROVIDERS, Budget, link_for, ordered

log = logging.getLogger("finder")

#: Más cerca que esto (y sin mar por medio) no hace falta ningún billete.
NEAR_KM = 25
#: Hasta dónde se buscan lugares alrededor de cada punto, y cuántos (en tren, cuántos pares de estaciones).
RADIUS_KM = {"flight": 100, "ship": 100, "train": 60, "bus": 40}
MAX_NODES = {"flight": 5, "ship": 3, "train": 3, "bus": 2}
#: Distancia mínima para volar (salvo a otra isla).
MIN_FLIGHT_KM = 150
#: Ciudades de transbordo que se prueban, y lugares de cada punto que se combinan con ellas.
MAX_HUBS, HUB_NODES = 6, 2
#: Pares sin caché que se preguntan a una web «probe», tope de peticiones de cobertura y validez de lo guardado.
MAX_PROBES, COVERAGE_REQUESTS, COVERAGE_DAYS = 12, 25, 14
#: Rutas a las que se pide precio (y cuántas directas como mucho), y tope de peticiones de precios de cada web.
MAX_ROUTES, MAX_DIRECT, PRICE_REQUESTS = 12, 6, 60
#: Días por trayecto en las webs que gastan una petición por día.
DAY_BY_DAY = 7
MAX_WINDOW = 62
COVERAGE_TIMEOUT, PRICE_TIMEOUT = 90, 240
#: Segundos que se guarda una búsqueda acabada.
KEEP = 3600
#: Errores seguidos de una web tras los que no se le pregunta más.
MAX_ERRORS = 2
#: Precio orientativo por transporte (fijo, por km). Solo decide a qué rutas se pide precio: nunca se enseña.
GUESS = {"flight": (25, 0.04), "train": (10, 0.09), "bus": (5, 0.05), "ship": (25, 0.30)}

#: Ciudades donde tiene sentido cambiar de transporte: los lugares de cada una.
HUBS: dict[str, tuple[str, ...]] = {
    "madrid": ("MAD", "60000", "17000", "B13508"), "barcelona": ("BCN", "71801", "ESBCN", "B5178"),
    "sevilla": ("SVQ", "51003", "B18388"), "malaga": ("AGP", "54413", "ESAGP", "B18378"),
    "valencia": ("VLC", "03216", "ESVLC", "B22618"), "alicante": ("ALC", "60911", "B25301"),
    "zaragoza": ("04040", "B21908"), "bilbao": ("BIO", "13200", "B5188"), "cordoba": ("50500", "B21858"),
    "huelva": ("43019", "ESHUV", "B18358"), "cadiz": ("51405", "ESCAD"), "algeciras": ("ESALG", "B23571"),
    "mallorca": ("PMI", "ESPMI"), "tenerife": ("TFN", "TFS", "ESTCI", "ESCRT"),
    "gran-canaria": ("LPA", "ESLPA", "ESAGA"), "lisboa": ("LIS", "B13938"), "oporto": ("OPO", "B14068"),
    "paris": ("ORY", "CDG", "BVA", "B2015"), "londres": ("STN", "LGW", "LHR", "B3848"),
    "milan": ("BGY", "MXP", "B1194"), "roma": ("FCO", "CIA", "B2075"), "bruselas": ("CRL", "BRU", "B1785"),
    "amsterdam": ("AMS", "B1334"), "berlin": ("BER", "B0088"),
}

MESSAGES = {
    "no_nodes": "No hay ningún aeropuerto, estación, puerto o parada de los transportes elegidos cerca de uno de los dos "
                "puntos. Prueba con más transportes o mueve el punto.",
    "no_routes": "Ninguna web de las que consultamos une esos dos puntos, ni directamente ni con un transbordo.",
    "no_prices": "Hay trayectos entre esos dos puntos, pero ninguna web ha dado precio para esas fechas. Prueba con más "
                 "fechas u otras noches.",
}
UNCONFIRMED = "Enlace sin confirmar: alguna web no da las horas. Compruébalas antes de comprar."

Edge = tuple[str, str, str]  # (transporte, origen, destino)


@dataclass(frozen=True)
class Query:
    start: geo.Point
    end: geo.Point
    date_from: date
    date_to: date
    party: Party
    kinds: tuple[str, ...] = ()  # vacío = todos
    one_way: bool = False
    min_nights: int = 1
    max_nights: int = 1

    def view(self) -> dict:
        return {"from": self.start.view(), "to": self.end.view(), "kinds": list(self.kinds),
                "date_from": self.date_from.isoformat(), "date_to": self.date_to.isoformat(), "one_way": self.one_way,
                "min_nights": self.min_nights, "max_nights": self.max_nights, "party": self.party.view()}

    def window(self, back: bool) -> tuple[date, date]:
        if not back:
            return self.date_from, self.date_to
        return self.date_from + timedelta(days=self.min_nights), self.date_to + timedelta(days=self.max_nights)


@dataclass(frozen=True)
class Route:
    """Una ruta: sus trayectos y, por sentido, los accesos y márgenes."""
    legs: tuple[Edge, ...]
    out: geo.Way
    back: geo.Way
    hub: str = ""

    def edges(self, back: bool) -> tuple[Edge, ...]:
        return self.back.legs if back else self.legs


def flipped(edge: Edge) -> Edge:
    return edge[0], edge[2], edge[1]


# --------------------------------------------------------------------- lugares y rutas
def _nearby(point: geo.Point, kind: str, radius: float) -> list[tuple[float, str]]:
    """Lugares de un transporte a menos de `radius` km por la misma tierra, del más cercano al más lejano."""
    node = next(n for n, m in places.NODE_MODES.items() if m == kind)
    land = geo.landmass(point.lat, point.lon)
    # Filtro barato antes de la trigonometría: un grado de latitud son unos 111 km.
    near = [(geo.km(point, p), p.code) for p in places.catalog().values()
            if p.kind == node and p.lat is not None and abs(p.lat - point.lat) * 111 <= radius]
    return sorted((d, c) for d, c in near
                  if d <= radius and geo.landmass(places.get(c).lat, places.get(c).lon) == land)


def _train_pairs(a: list[tuple[float, str]], b: list[tuple[float, str]], limit: int) -> list[tuple[str, str]]:
    """Pares de estaciones con tren directo, por lo que se tarda contando el acceso (a unos 45 km/h)."""
    times = geo.train_times()
    pairs = [(times[(o, d)] + (x + y) * 60 / 45, o, d) for x, o in a for y, d in b if (o, d) in times]
    return [(o, d) for _t, o, d in sorted(pairs)[:limit]]


def _direct_edges(q: Query, use: list[str], near: dict) -> list[Edge]:
    crossing = geo.landmass(q.start.lat, q.start.lon) != geo.landmass(q.end.lat, q.end.lon)
    out: list[Edge] = []
    for kind in use:
        a, b = near[kind]
        if kind == "train":
            out += [(kind, o, d) for o, d in _train_pairs(a, b, MAX_NODES[kind])]
        elif kind != "flight" or crossing or geo.km(q.start, q.end) >= MIN_FLIGHT_KM:
            pairs = [(x + y, o, d) for x, o in a[:MAX_NODES[kind]] for y, d in b[:MAX_NODES[kind]] if o != d]
            out += [(kind, o, d) for _km, o, d in sorted(pairs)]
    return out


def _hubs(q: Query, use: list[str], near: dict) -> dict[str, tuple[list[Edge], list[Edge]]]:
    """Ciudades de transbordo que pillan de camino, con sus trayectos posibles a cada lado.

    Por turnos entre las cercanas al origen, las cercanas al destino y las de en medio, cada grupo por rodeo: solo por
    rodeo ganarían siempre las pegadas a un extremo y nunca saldría Madrid."""
    direct = geo.km(q.start, q.end)
    groups: tuple[list, list, list] = ([], [], [])
    for name, codes in HUBS.items():
        points = [p for p in map(geo.node_point, codes) if p]
        if not points or any(geo.km(p, e) <= 60 and geo.ground(p, e) for p in points for e in (q.start, q.end)):
            continue  # está en un extremo
        a, b = geo.km(q.start, points[0]), geo.km(points[0], q.end)
        edges = _hub_edges(q, name, use, near) if a + b <= 1.6 * direct + 300 else ([], [])
        if edges[0] and edges[1]:
            groups[0 if a < direct / 4 else 1 if b < direct / 4 else 2].append((a + b, name, edges))
    lines = [sorted(g, key=lambda x: x[:2]) for g in groups]
    turns = [line[i] for i in range(MAX_HUBS) for line in lines if i < len(line)]
    return {name: edges for _d, name, edges in turns[:MAX_HUBS]}


def _hub_edges(q: Query, hub: str, use: list[str], near: dict) -> tuple[list[Edge], list[Edge]]:
    """Trayectos posibles del origen a la ciudad de transbordo y de ella al destino."""
    first: list[Edge] = []
    second: list[Edge] = []
    for kind in use:
        nodes = [(0.0, c) for c in HUBS[hub] if places.get(c) and places.nodes(c, kind) == (c,)]
        a, b = near[kind]
        if kind == "train":
            first += [(kind, o, d) for o, d in _train_pairs(a, nodes, HUB_NODES)]
            second += [(kind, o, d) for o, d in _train_pairs(nodes, b, HUB_NODES)]
            continue

        def far(x: str, y: str) -> bool:
            px, py = geo.node_point(x), geo.node_point(y)
            return kind != "flight" or geo.km(px, py) >= MIN_FLIGHT_KM or geo.ground(px, py) is None

        first += [(kind, o, h) for _x, o in a[:HUB_NODES] for _y, h in nodes if o != h and far(o, h)]
        second += [(kind, h, d) for _x, d in b[:HUB_NODES] for _y, h in nodes if h != d and far(h, d)]
    return first, second


def _route(q: Query, legs: tuple[Edge, ...], hub: str = "") -> Route | None:
    seats = q.party.seats
    out = geo.way(q.start, legs, q.end, seats)
    back = geo.way(q.end, [flipped(e) for e in reversed(legs)], q.start, seats)
    if out is None or back is None or out.access.km + out.egress.km > 0.75 * geo.km(q.start, q.end) * geo.ROAD:
        return None
    return Route(legs, out, back, hub)


def _guess(q: Query, r: Route) -> float:
    """Precio orientativo de la ruta (solo para ordenar)."""
    total = r.out.cost
    for kind, o, d in r.legs:
        fixed, per_km = GUESS[kind]
        total += (fixed + per_km * geo.km(geo.node_point(o), geo.node_point(d))) * q.party.seats
    return total


def choose_routes(q: Query, direct: list[Edge], via: dict[str, tuple[list[Edge], list[Edge]]],
                  operated: set[Edge]) -> list[Route]:
    """Las rutas a las que se pide precio: las directas más rápidas y después las de un transbordo, alternando la más
    rápida y la más barata (a ojo), con dos como mucho por ciudad y pareja de transportes para no repetir la misma."""
    routes = [r for e in direct if e in operated and (r := _route(q, (e,)))]
    routes = sorted(routes, key=lambda r: r.out.minutes())[:MAX_DIRECT]
    linked = [r for hub, (first, second) in via.items() for a in first if a in operated for b in second
              if b in operated and (r := _route(q, (a, b), hub)) and r.out.linked() <= trips.MAX_LINKED]
    fast = sorted(linked, key=lambda r: r.out.minutes())
    cheap = sorted(linked, key=lambda r: _guess(q, r))
    seen: dict[tuple, int] = {}
    chosen: set[tuple[Edge, ...]] = set()
    turn = 0
    while len(routes) < MAX_ROUTES and (fast or cheap):
        line = (fast if turn % 2 == 0 else cheap) or fast or cheap
        turn += 1
        r = line.pop(0)
        group = (r.hub, r.legs[0][0], r.legs[1][0])
        if r.legs in chosen or seen.get(group, 0) >= 2:
            continue
        chosen.add(r.legs)
        seen[group] = seen.get(group, 0) + 1
        routes.append(r)
    return routes


# ------------------------------------------------------------------------- elección
def frontier(options: list[dict]) -> list[dict]:
    """Las opciones que ninguna otra mejora a la vez en precio (`total`) y en tiempo (`minutes`)."""
    out: list[dict] = []
    for o in sorted(options, key=lambda o: (o["total"], o["minutes"], o["key"])):
        if not out or o["minutes"] < out[-1]["minutes"]:
            out.append(o)
    return out


def pick(options: list[dict]) -> list[dict]:
    """[{**opción, "labels": […]}]: la más barata («cheapest»), la más rápida («fastest») y la más equilibrada
    («balanced»). La equilibrada es, entre las que ninguna otra mejora en todo, la de menor suma de precio y tiempo
    llevados cada uno a una escala de 0 (el mejor) a 1 (el peor); a igualdad, la más barata. Una opción que gana en
    varias cosas sale una vez con todas sus etiquetas."""
    best = frontier(options)
    if not best:
        return []

    def scale(field_: str):
        lo, hi = min(o[field_] for o in best), max(o[field_] for o in best)
        return lambda o: (o[field_] - lo) / (hi - lo) if hi > lo else 0.0

    price, minutes = scale("total"), scale("minutes")
    # Redondeado: 0,1 + 0,9 no debe ganar a 1 por un decimal perdido.
    balanced = min(best, key=lambda o: (round(price(o) + minutes(o), 6), o["total"], o["key"]))
    out: dict[tuple, dict] = {}
    for label, o in (("cheapest", best[0]), ("fastest", best[-1]), ("balanced", balanced)):
        out.setdefault(o["key"], {**o, "labels": []})["labels"].append(label)
    return list(out.values())


# ------------------------------------------------------------------------- búsqueda
@dataclass
class Search:
    user_id: int
    query: Query
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = "running"  # running | done | cancelled | error
    phase: str = "coverage"  # coverage | prices | done
    reason: str | None = None  # near | no_nodes | no_routes | no_prices
    message: str = ""
    done: int = 0
    total: int = 0
    notes: list[str] = field(default_factory=list)
    routes: list[Route] = field(default_factory=list)
    #: Webs que operan cada trayecto (de ida) y precios de cada uno: {trayecto: {web: [DayPrice]}}.
    operated: dict[Edge, list[str]] = field(default_factory=dict)
    prices: dict[Edge, dict[str, list]] = field(default_factory=dict)
    #: Peticiones hechas a cada web.
    spent: dict[str, int] = field(default_factory=dict)
    finished: float | None = None
    stop: threading.Event = field(default_factory=threading.Event)
    lock: threading.RLock = field(default_factory=threading.RLock)
    #: Todo lo que se ha enseñado, por id: se puede vigilar un resultado aunque otro mejor lo haya sustituido.
    offered: dict[str, dict] = field(default_factory=dict)
    version: int = 0
    _picked: tuple[int, list[dict]] = (-1, [])

    # ---- control
    def cancel(self):
        with self.lock:
            if self.status == "running":
                self.finish("cancelled")

    def finish(self, status: str = "done", reason: str | None = None, message: str = ""):
        with self.lock:
            if self.status != "running":
                return
            self.status, self.reason, self.phase = status, reason, "done"
            self.message = message or MESSAGES.get(reason or "", "")
            self.finished = time.monotonic()
            self.stop.set()

    def note(self, text: str):
        with self.lock:
            if text not in self.notes and self.status == "running":
                self.notes.append(text)

    # ---- fases
    def run(self):
        try:
            self._run()
        except Exception as exc:  # noqa: BLE001 - un fallo inesperado se le dice al usuario, no se queda colgado
            log.exception("La búsqueda ha fallado")
            self.finish("error", message=f"La búsqueda ha fallado ({type(exc).__name__}). Vuelve a intentarlo.")
        log.info("Búsqueda %s: peticiones por web %s", self.status, dict(sorted(self.spent.items())))

    def _run(self):
        q = self.query
        ground = geo.ground(q.start, q.end, q.party.seats)
        if ground and geo.km(q.start, q.end) <= NEAR_KM:
            how = "andando" if ground.mode == "walk" else f"en transporte local, por unos {fmt.fmt_price(ground.cost)}"
            self.finish(reason="near", message=f"Los dos puntos están a unos {ground.km:.0f} km: llegas en unos "
                        f"{ground.minutes} minutos {how}, sin comprar ningún billete.")
            return
        webs = {k: PROVIDERS[k] for k in ordered(PROVIDERS)
                if kinds.get(PROVIDERS[k].kind).transport and not PROVIDERS[k].needs_browser}
        use = [k.key for k in kinds.transports()
               if (not q.kinds or k.key in q.kinds) and any(p.kind == k.key for p in webs.values())]
        near = {k: (_nearby(q.start, k, RADIUS_KM[k]), _nearby(q.end, k, RADIUS_KM[k])) for k in use}
        if not any(a for a, _b in near.values()) or not any(b for _a, b in near.values()):
            self.finish(reason="no_nodes")
            return
        direct = _direct_edges(q, use, near)
        via = _hubs(q, use, near)
        # Por orden de interés: el tope de cada web se gasta antes en lo directo.
        wanted = list(dict.fromkeys(direct + [e for first, second in via.values() for e in first + second]))
        self._each([(key, [(o, d) for k, o, d in wanted if k == p.kind]) for key, p in webs.items()],
                   self._cover, COVERAGE_REQUESTS, COVERAGE_TIMEOUT)
        if self.status != "running":
            return
        with self.lock:
            self.routes = choose_routes(q, direct, via, set(self.operated))
        if not self.routes:
            self.finish(reason="no_routes")
            return
        self.phase = "prices"
        work = []
        for key in webs:
            # Cada ida con su vuelta: así no quedan idas sueltas si se acaba el tope.
            edges = [(e, back) for r in self.routes for e in r.legs if key in self.operated.get(e, ())
                     for back in ((False,) if q.one_way else (False, True))]
            work.append((key, list(dict.fromkeys(edges))))
        self._each(work, self._price, PRICE_REQUESTS, PRICE_TIMEOUT)
        self.finish(reason=None if self.results() else "no_prices")

    def _each(self, work: list[tuple[str, list]], step, limit: int, timeout: float):
        """`step(web, tareas)` de todas las webs a la vez, cada una en su hilo y con su tope de peticiones."""
        work = [(key, items) for key, items in work if items]
        with self.lock:
            self.done, self.total = 0, sum(len(items) for _k, items in work) if step == self._price else len(work)
        if not work:
            return
        halt = threading.Event()  # para esta fase sin dar por cancelada la búsqueda

        def job(key: str, items: list):
            budget = Budget(limit, halt)
            token = BUDGET.set(budget)
            try:
                step(key, items)
            except Exception as exc:  # noqa: BLE001 - una web rota no tumba la búsqueda
                log.warning("%s: %s", key, type(exc).__name__)
                self.note(f"{PROVIDERS[key].label if key in PROVIDERS else key}: no se ha podido consultar.")
            finally:
                BUDGET.reset(token)
                with self.lock:
                    self.spent[key] = self.spent.get(key, 0) + budget.spent

        pool = ThreadPoolExecutor(max_workers=len(work), thread_name_prefix="busqueda")
        jobs = [pool.submit(job, key, items) for key, items in work]
        deadline = time.monotonic() + timeout
        pending = set(jobs)
        while pending and time.monotonic() < deadline and not self.stop.is_set():
            _done, pending = wait(pending, timeout=0.2)
        halt.set()
        pool.shutdown(wait=False)
        if pending and not self.stop.is_set():
            late = [PROVIDERS[work[jobs.index(j)][0]].label for j in pending]
            self.note(f"{', '.join(sorted(late))}: tardaba demasiado, puede faltar alguna opción.")

    def _cover(self, key: str, pairs: list[tuple[str, str]]):
        """Qué trayectos opera una web: lo que ya se sabe y, de lo demás, lo primero que quepa en su tope."""
        prov = PROVIDERS[key]
        if prov.coverage == "probe":
            since = (datetime.now() - timedelta(days=COVERAGE_DAYS)).isoformat(timespec="seconds")
            with db.connect() as con:
                known = db.cached_routes(con, key, pairs, since)
            ask = [p for p in pairs if p not in known][:MAX_PROBES]
            pairs = [p for p in pairs if p in known or p in ask]
        elif prov.coverage == "universal":
            pairs = pairs[:prov.max_routes or places.MAX_PAIRS]
        res = coverage.check(key, pairs, COVERAGE_DAYS)
        with self.lock:
            self.done += 1
            if self.status != "running":
                return
            for o, d in res.routes:
                self.operated.setdefault((prov.kind, o, d), []).append(key)
        if res.status == "error" and not BUDGET.get().stop.is_set():
            why = "rechaza la consulta ahora mismo" if "rechaza la consulta" in res.reason else "no se ha podido consultar"
            self.note(f"{prov.label}: {why}, puede faltar alguna opción.")

    def _price(self, key: str, tasks: list[tuple[Edge, bool]]):
        prov, budget = PROVIDERS[key], BUDGET.get()
        settings = db.get_settings()
        errors_ = 0
        for edge, back in tasks:
            if budget.stop.is_set():
                return
            real = flipped(edge) if back else edge
            lo, hi = self.query.window(back)
            if prov.window_aware:
                if hi > lo + timedelta(days=DAY_BY_DAY - 1):
                    hi = lo + timedelta(days=DAY_BY_DAY - 1)
                    self.note(f"{prov.label}: solo se han mirado los {DAY_BY_DAY} primeros días de cada trayecto (su web "
                              "da un día cada vez). Al vigilar la ruta se miran más.")
            months = (hi.year - lo.year) * 12 + hi.month - lo.month + 1
            if budget.left < ((hi - lo).days + 1 if prov.window_aware else months + 2):
                self.note(f"{prov.label}: no se han consultado todas las rutas para no saturar su web.")
                return
            rows, errors = checker.fetch_routes(
                None, {**settings, "max_months": months}, {"name": "búsqueda", "max_stops": 0}, prov, [real[1:]], None,
                self.query.party, (lo, hi), lo)
            rows = [p for p in rows if lo <= p.day <= hi]
            with self.lock:
                self.done += 1
                if self.status != "running":
                    return
                if rows:
                    self.prices.setdefault(real, {})[key] = rows
                    self.version += 1
            if errors:
                if any("BudgetExhausted" in e for e in errors):
                    if not budget.stop.is_set():
                        self.note(f"{prov.label}: no se han consultado todas las rutas para no saturar su web.")
                    return
                errors_ += 1
                blocked = any("ProviderBlocked" in e for e in errors)
                if not budget.stop.is_set():
                    self.note(f"{prov.label}: " + ("rechaza la consulta ahora mismo" if blocked else "ha dado algún error")
                              + ", puede faltar alguna opción.")
                if blocked or errors_ >= MAX_ERRORS:
                    return

    # ---- resultados
    def _rows(self, edge: Edge) -> dict[str, list[dict]]:
        """Precios de un trayecto por día, con la misma forma que `trips.rows_by_day`."""
        kind, o, d = edge
        out: dict[str, list[dict]] = {}
        for key, rows in self.prices.get(edge, {}).items():
            for p in rows:
                out.setdefault(p.day.isoformat(), []).append({
                    "flight_date": p.day.isoformat(), "price": p.price_eur, "provider": key, "origin": o, "destination": d,
                    "link": link_for(key, o, d, p.day), "departs_at": db.minutes(p.departure),
                    "arrives_at": db.minutes(p.arrival), "estimated": p.estimated, "stops": p.stops})
        return out

    def _ways(self, route: Route, back: bool) -> dict[str, list[dict]]:
        """Opciones de cada día en un sentido (las que ninguna mejora a la vez en precio y tiempo)."""
        way = route.back if back else route.out
        by_day = [self._rows(e) for e in route.edges(back)]
        if len(by_day) == 1:
            found = {day: [(r, [r], None) for r in rows] for day, rows in by_day[0].items()}
        else:
            linked = trips.chain(by_day[0], by_day[1], way.margin, way.linked(), way.arrival, way.ride(0)[0])
            found = {day: [(r, r["segments"], r["connection"]) for r in rows] for day, rows in linked.items()}
        out = {}
        for day, rows in found.items():
            options = []
            for r, segments, connection in rows:
                minutes = way.minutes(segments, connection and connection["wait"])
                options.append({"total": round(r["price"] + way.cost, 2), "minutes": minutes, "price": r["price"],
                                "date": day, "segments": segments, "connection": connection, "way": way,
                                "key": tuple((s["provider"], s["flight_date"], s["departs_at"] or "") for s in segments)})
            out[day] = frontier(options)
        return out

    def options(self) -> list[dict]:
        q, out = self.query, []
        lo, hi = q.date_from.isoformat(), q.date_to.isoformat()
        for n, route in enumerate(self.routes):
            there = {d: o for d, o in self._ways(route, False).items() if lo <= d <= hi}
            back = None if q.one_way else self._ways(route, True)
            for day, outs in there.items():
                if back is None:
                    out += [self._option(n, route, o, None, None) for o in outs]
                    continue
                for nights in range(q.min_nights, q.max_nights + 1):
                    for r in back.get((date.fromisoformat(day) + timedelta(days=nights)).isoformat(), ()):
                        out += [self._option(n, route, o, r, nights) for o in outs]
        return out

    @staticmethod
    def _option(n: int, route: Route, there: dict, back: dict | None, nights: int | None) -> dict:
        ways = [w for w in (there, back) if w]
        return {"total": round(sum(w["total"] for w in ways), 2), "minutes": sum(w["minutes"] for w in ways),
                "key": (there["date"], nights or 0, n, *(w["key"] for w in ways)), "route": route, "out": there,
                "back": back, "nights": nights}

    def results(self) -> list[dict]:
        """Hasta tres resultados con los precios que haya hasta ahora."""
        with self.lock:
            if self._picked[0] != self.version:
                found = pick(self.options())
                views = []
                for o in found:
                    rid = hashlib.sha256(repr(o["key"]).encode()).hexdigest()[:16]
                    self.offered[rid] = o
                    views.append(self._result(rid, o))
                self._picked = (self.version, views)
            return self._picked[1]

    def _result(self, rid: str, o: dict) -> dict:
        def view(w: dict | None) -> dict | None:
            if w is None:
                return None
            steps = w["way"].steps(w["segments"])
            return {"date": w["date"], "minutes": w["minutes"], "price": w["price"], "access": w["way"].cost,
                    "connection": w["connection"], "steps": steps,
                    # Esperas y embarques: lo que falta para que los pasos sumen el total de puerta a puerta.
                    "buffer": w["minutes"] - sum(s["minutes"] for s in steps)}

        out, back = view(o["out"]), view(o["back"])
        ways = [w for w in (out, back) if w]
        warnings = [trips.SEPARATE_TICKETS] if len(o["route"].legs) > 1 else []
        if any((w["connection"] or {}).get("confirmed") is False for w in ways):
            warnings.append(UNCONFIRMED)
        return {"id": rid, "labels": o["labels"], "total": o["total"],
                "tickets": round(sum(w["price"] for w in ways), 2), "access": round(sum(w["access"] for w in ways), 2),
                "per_person": round(o["total"] / self.query.party.size, 2), "minutes": o["minutes"],
                "minutes_estimated": any(s["minutes_estimated"] for w in ways for s in w["steps"] if s["type"] == "segment"),
                "nights": o["nights"], "warnings": warnings, "out": out, "ret": back}

    def view(self) -> dict:
        with self.lock:
            return {"id": self.id, "status": self.status, "phase": self.phase,
                    "progress": {"done": self.done, "total": self.total}, "reason": self.reason, "message": self.message,
                    "notes": list(self.notes), "query": self.query.view(), "results": self.results()}

    # ---- vigilar
    def trip_legs(self, option: dict, stamp: str) -> dict[str, dict]:
        """Los tramos del viaje para `db.create_trip` de un resultado, por papel."""
        route: Route = option["route"]
        out = {}
        for direction, back in (("outbound", False), ("return", True)):
            if back and self.query.one_way:
                continue
            for role, edge in zip(trips.WAY_ROLES[direction], route.edges(back)):
                kind, o, d = edge
                priced = self.prices.get(edge, {})
                keys = [k for k in self.operated[flipped(edge) if back else edge] if k in PROVIDERS]
                # Las que han dado precio operan seguro; del resto de la vuelta no se ha comprobado nada.
                out[role] = {
                    "name": places.route_label(o, d, kind, " → ")[:200], "kind": kind, "origin": o, "destination": d,
                    "providers": keys, "max_price": None, "discount_pct": 30.0, "date_from": None, "date_to": None,
                    "max_stops": 0, "enabled": True,
                    "coverage": {k: {"routes": [(o, d)], "active": True,
                                     "checked_at": stamp if not back or k in priced else None} for k in keys}}
        return out

    def save_prices(self, con, legs: dict[str, dict], stamp: str):
        """Guarda en los tramos recién creados los precios ya encontrados: el viaje nace con datos."""
        with self.lock:
            for w in legs.values():
                for key, rows in self.prices.get((w["kind"], w["origin"], w["destination"]), {}).items():
                    db.insert_prices(con, w["id"], key, stamp, rows)


# ------------------------------------------------------------------------- registro
_searches: dict[int, Search] = {}  # una por usuario
_searches_lock = threading.Lock()


def start(user_id: int, query: Query) -> Search:
    """Empieza una búsqueda en segundo plano; la anterior del usuario se cancela y se olvida."""
    search = Search(user_id, query)
    with _searches_lock:
        for uid, s in list(_searches.items()):
            if s.finished is not None and time.monotonic() - s.finished > KEEP:
                del _searches[uid]
        previous = _searches.get(user_id)
        _searches[user_id] = search
    if previous:
        previous.cancel()
    threading.Thread(target=search.run, name="busqueda", daemon=True).start()
    return search


def get(user_id: int, search_id: str) -> Search | None:
    """La búsqueda del usuario (None si es de otro, ha caducado o la ha sustituido otra)."""
    with _searches_lock:
        s = _searches.get(user_id)
    if s is None or s.id != search_id or (s.finished is not None and time.monotonic() - s.finished > KEEP):
        return None
    return s
