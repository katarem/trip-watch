"""Geografía del buscador de rutas (3.1): distancias, accesos estimados y duración de cada trayecto. Sin red.

Una ruta va de un punto del mapa a otro: acceso → billete [→ traslado → billete] → acceso. Aquí se calcula todo lo que
no da ninguna web: cuánto se tarda y cuánto cuesta llegar a la estación, el margen de una conexión y la duración de un
trayecto del que no se saben las horas. Son estimaciones por distancia (en transporte público) y se enseñan como tales.

No se cruza el mar «por tierra»: cada isla de `LANDMASSES` es una tierra distinta (Santa Cruz de Tenerife y Agaete están
a menos de 70 km en línea recta, pero entre ellas hay que coger un barco o un avión).
"""
from __future__ import annotations

import csv
import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from importlib import resources
from zoneinfo import ZoneInfo

from . import places

#: Kilómetros por carretera por cada kilómetro en línea recta.
ROAD = 1.3
WALK_KM, WALK_KMH = 1.5, 4.5
#: Transporte local: espera (min), velocidad en los primeros `CITY_KM` km y después, y precio por plaza.
LOCAL_WAIT, CITY_KM, CITY_KMH, FAR_KMH = 10, 30, 30, 70
LOCAL_FARE, LOCAL_FARE_KM = 1.5, 0.10
#: Minutos antes de salir (llegar, facturar, embarcar) y al llegar (bajar, equipaje) de cada transporte.
BEFORE = {"flight": 90, "ship": 45, "train": 20, "bus": 15}
AFTER = {"flight": 30, "ship": 15, "train": 5, "bus": 5}
#: Colchón de una conexión entre dos billetes independientes, y margen de un vuelo a otro en el mismo aeropuerto.
CUSHION, SAME_AIRPORT = 30, 150

#: Islas (sur, oeste, norte, este), aproximadas y en orden: la primera que contiene un punto. Lo demás es «continente».
LANDMASSES: tuple[tuple[str, float, float, float, float], ...] = (
    ("la-gomera", 28.0, -17.38, 28.25, -17.07), ("tenerife", 27.95, -16.95, 28.62, -16.08),
    ("gran-canaria", 27.7, -15.9, 28.2, -15.3), ("fuerteventura", 28.0, -14.55, 28.78, -13.8),
    ("lanzarote", 28.82, -13.95, 29.45, -13.4), ("la-palma", 28.4, -18.05, 28.9, -17.7),
    ("el-hierro", 27.6, -18.2, 27.9, -17.85), ("formentera", 38.62, 1.35, 38.81, 1.6),
    ("ibiza", 38.82, 1.15, 39.13, 1.65), ("menorca", 39.78, 3.75, 40.1, 4.35), ("mallorca", 39.2, 2.3, 40.0, 3.5),
    ("madeira", 32.6, -17.3, 32.9, -16.6), ("sao-miguel", 37.7, -25.9, 37.95, -25.1),
    ("terceira", 38.6, -27.4, 38.85, -27.0), ("irlanda", 51.4, -10.7, 55.45, -5.42),
    ("gran-bretana", 50.0, -6.5, 51.05, 1.45), ("gran-bretana", 51.05, -7.7, 60.9, 1.8),
    ("corcega", 41.35, 8.5, 43.05, 9.6), ("cerdena", 38.8, 8.1, 41.3, 9.9), ("sicilia", 36.6, 12.3, 38.32, 15.62),
    ("malta", 35.78, 14.15, 36.1, 14.6), ("creta", 34.9, 23.5, 35.7, 26.35), ("rodas", 35.85, 27.65, 36.5, 28.25),
    ("chipre", 34.5, 32.2, 35.75, 34.6), ("africa", 27.5, -13.2, 35.93, 11.7),
)


@dataclass(frozen=True)
class Point:
    label: str
    lat: float
    lon: float

    def view(self) -> dict:
        return {"label": self.label, "lat": self.lat, "lon": self.lon}


@dataclass(frozen=True)
class Ground:
    """Un acceso o un traslado por tierra (estimado): a pie («walk») o en transporte local («local»)."""
    mode: str
    km: float
    minutes: int
    cost: float


def km(a, b) -> float:
    """Distancia en línea recta (círculo máximo) entre dos cosas con `lat` y `lon`."""
    la, lb = math.radians(a.lat), math.radians(b.lat)
    h = math.sin((lb - la) / 2) ** 2 + math.cos(la) * math.cos(lb) * math.sin(math.radians(b.lon - a.lon) / 2) ** 2
    return 2 * 6371 * math.asin(min(1.0, math.sqrt(h)))


def landmass(lat: float, lon: float) -> str:
    return next((name for name, s, w, n, e in LANDMASSES if s <= lat <= n and w <= lon <= e), "")


def ground(a, b, seats: int = 1) -> Ground | None:
    """Cómo ir por tierra de un punto a otro para `seats` plazas; None si hay mar por medio."""
    if landmass(a.lat, a.lon) != landmass(b.lat, b.lon):
        return None
    road = km(a, b) * ROAD
    if road <= WALK_KM:
        return Ground("walk", round(road, 1), max(1, round(road / WALK_KMH * 60)), 0.0)
    minutes = LOCAL_WAIT + 60 * min(road, CITY_KM) / CITY_KMH + 60 * max(0.0, road - CITY_KM) / FAR_KMH
    return Ground("local", round(road, 1), round(minutes), round((LOCAL_FARE + LOCAL_FARE_KM * road) * seats, 2))


def node_point(code: str) -> Point | None:
    """El lugar de un transporte como punto (None si no se sabe dónde está)."""
    p = places.get(code)
    if p is None or p.lat is None:
        return None
    return Point(p.label if p.kind == "airport" else p.name, p.lat, p.lon)


@lru_cache(maxsize=1)
def train_times() -> dict[tuple[str, str], int]:
    """Minutos del tren directo más rápido entre dos estaciones (horarios de Renfe, `scripts/build_nodes.py`)."""
    path = places.DATA_DIR / "train_times.csv"
    if not path.exists():
        return {}
    with open(path, encoding="utf-8") as f:
        return {(r["origin"], r["destination"]): int(r["minutes"]) for r in csv.DictReader(f)}


def travel_minutes(kind: str, origin: str, destination: str) -> int:
    """Duración estimada en el vehículo, sin esperas."""
    if kind == "train" and (origin, destination) in train_times():
        return train_times()[(origin, destination)]
    a, b = node_point(origin), node_point(destination)
    dist = km(a, b) if a and b else 0.0
    fixed, speed = {"flight": (35, 720), "ship": (20, 45), "train": (10, 120)}.get(kind, (0, 65))
    return round(fixed + dist / speed * 60)


_ZONE_COORDS = re.compile(r"^([+-]\d{4,6})([+-]\d{5,7})$")


@lru_cache(maxsize=1)
def _zones() -> dict[str, list[tuple[float, float, str]]]:
    """Zonas horarias de cada país con sus coordenadas (`zone.tab` de tzdata)."""
    def degrees(text: str, whole: int) -> float:
        sign, digits = (-1 if text[0] == "-" else 1), text[1:]
        rest = digits[whole:]
        return sign * (int(digits[:whole]) + int(rest[:2]) / 60 + (int(rest[2:]) / 3600 if len(rest) > 2 else 0))

    out: dict[str, list[tuple[float, float, str]]] = {}
    text = resources.files("tzdata").joinpath("zoneinfo", "zone.tab").read_text("utf-8")
    for line in text.splitlines():
        cols = line.split("\t")
        m = _ZONE_COORDS.match(cols[1]) if len(cols) >= 3 and not line.startswith("#") else None
        if m:
            out.setdefault(cols[0], []).append((degrees(m[1], 2), degrees(m[2], 3), cols[2]))
    return out


@lru_cache(maxsize=4096)
def zone(code: str) -> ZoneInfo | None:
    """Zona horaria de un lugar: la más cercana de su país (Canarias no lleva la hora de Madrid)."""
    p = places.get(code)
    if p is None or p.lat is None:
        return None
    near = sorted(_zones().get(p.country, []), key=lambda z: km(p, Point("", z[0], z[1])))
    return ZoneInfo(near[0][2]) if near else None


def clock_minutes(origin: str, destination: str, departs_at: str | None, arrives_at: str | None) -> int | None:
    """Duración real a partir de la salida y la llegada (hora local de cada lugar); None si falta algo."""
    a, b = zone(origin), zone(destination)
    if not (departs_at and arrives_at and a and b):
        return None
    minutes = (datetime.fromisoformat(arrives_at).replace(tzinfo=b)
               - datetime.fromisoformat(departs_at).replace(tzinfo=a)).total_seconds() / 60
    return round(minutes) if minutes > 0 else None


@dataclass(frozen=True)
class Way:
    """Un sentido de la ruta: los puntos, sus billetes [(transporte, origen, destino)] y lo que se estima de él."""
    start: Point
    end: Point
    legs: tuple[tuple[str, str, str], ...]
    access: Ground
    egress: Ground
    transfer: Ground | None

    @property
    def cost(self) -> float:
        """Accesos y traslado, para todos los viajeros."""
        return round(sum(g.cost for g in (self.access, self.transfer, self.egress) if g), 2)

    @property
    def margin(self) -> int:
        """Minutos que hacen falta entre la llegada del primer billete y la salida del segundo."""
        if self.transfer is None:
            return 0
        (k1, _o1, d1), (k2, o2, _d2) = self.legs
        if k1 == k2 == "flight" and d1 == o2:
            return SAME_AIRPORT
        return self.transfer.minutes + AFTER[k1] + BEFORE[k2] + CUSHION

    def ride(self, i: int, row: dict | None = None) -> tuple[int, bool]:
        """(minutos en el vehículo del billete `i`, si son estimados): con las horas del precio si las trae."""
        kind, o, d = self.legs[i]
        real = clock_minutes(o, d, row.get("departs_at"), row.get("arrives_at")) if row else None
        return (real, False) if real is not None else (travel_minutes(kind, o, d), True)

    def arrival(self, row: dict) -> datetime | None:
        """Llegada estimada del primer billete (hora local del destino) si solo se sabe a qué hora sale."""
        _kind, o, d = self.legs[0]
        a, b = zone(o), zone(d)
        if not (row.get("departs_at") and a and b):
            return None
        leaves = datetime.fromisoformat(row["departs_at"]).replace(tzinfo=a).astimezone(timezone.utc)
        return (leaves + timedelta(minutes=self.ride(0)[0])).astimezone(b).replace(tzinfo=None)

    def linked(self) -> int:
        """Minutos estimados de los dos billetes con su margen (para no encadenar lo que no cabe en un día)."""
        return sum(self.ride(i)[0] for i in range(len(self.legs))) + self.margin

    def minutes(self, rows: list[dict] | None = None, wait: int | None = None) -> int:
        """De puerta a puerta. `wait`: el hueco real entre los dos billetes, si se conoce (si no, el margen)."""
        rides = sum(self.ride(i, rows[i] if rows else None)[0] for i in range(len(self.legs)))
        gap = (self.margin if wait is None else wait) if self.transfer else 0
        return (self.access.minutes + BEFORE[self.legs[0][0]] + rides + gap + AFTER[self.legs[-1][0]]
                + self.egress.minutes)

    def steps(self, rows: list[dict] | None = None) -> list[dict]:
        """Los pasos, en orden, para el panel. `rows`: el precio de cada billete (sin él, solo el trayecto)."""
        def moved(kind: str, g: Ground, a: Point, b: Point) -> dict:
            return {"type": kind, "mode": g.mode, "kind": None, "from": a.view(), "to": b.view(), "km": g.km,
                    "minutes": g.minutes, "price": g.cost, "estimated": True, "minutes_estimated": True,
                    "provider": None, "link": None, "departs_at": None, "arrives_at": None}

        ends = [(node_point(o), node_point(d)) for _k, o, d in self.legs]
        out = [moved("access", self.access, self.start, ends[0][0])]
        for i, ((kind, _o, _d), (a, b)) in enumerate(zip(self.legs, ends)):
            if i:
                out.append(moved("transfer", self.transfer, ends[0][1], a))
            row = rows[i] if rows else {}
            minutes, estimated = self.ride(i, row)
            out.append({"type": "segment", "mode": None, "kind": kind, "from": a.view(), "to": b.view(),
                        "km": round(km(a, b)), "minutes": minutes, "price": row.get("price"),
                        "estimated": bool(row.get("estimated")), "minutes_estimated": estimated,
                        "provider": row.get("provider"), "link": row.get("link"),
                        "departs_at": row.get("departs_at"), "arrives_at": row.get("arrives_at")})
        out.append(moved("access", self.egress, ends[-1][1], self.end))
        return out


def way(start: Point, legs, end: Point, seats: int = 1) -> Way | None:
    """El sentido `start` → billetes → `end`; None si algún acceso o el traslado no se puede hacer por tierra."""
    legs = tuple(tuple(leg) for leg in legs)
    ends = [(node_point(o), node_point(d)) for _k, o, d in legs]
    if not legs or len(legs) > 2 or any(p is None for pair in ends for p in pair):
        return None
    access, egress = ground(start, ends[0][0], seats), ground(ends[-1][1], end, seats)
    transfer = ground(ends[0][1], ends[1][0], seats) if len(legs) == 2 else None
    if access is None or egress is None or (len(legs) == 2 and transfer is None):
        return None
    return Way(start, end, legs, access, egress, transfer)
