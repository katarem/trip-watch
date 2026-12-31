"""Direcciones y puntos del mapa (3.1) con Nominatim, el buscador de OpenStreetMap (© colaboradores de OpenStreetMap).

Su política pide como mucho una petición por segundo, caché y nada de autocompletar: solo se llama cuando el usuario
manda la búsqueda o toca el mapa (lo que se sugiere al escribir sale del catálogo de lugares). Solo se le envía el texto
o las coordenadas, y nunca se escriben en el log.
"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict

import requests

from .providers.base import USER_AGENT

URL = "https://nominatim.openstreetmap.org"
INTERVAL, TIMEOUT = 1.0, 10
CACHE_SECONDS, CACHE_MAX = 30 * 86400, 1000
LIMIT, QUERY_MAX = 5, 200

_lock = threading.Lock()
_last = 0.0
_cache: OrderedDict[tuple, tuple[float, object]] = OrderedDict()


class GeocodeError(RuntimeError):
    """El buscador de direcciones no responde."""


def fetch(path: str, params: dict):
    """La petición (los tests la sustituyen)."""
    try:
        r = requests.get(f"{URL}{path}", params={**params, "format": "jsonv2", "accept-language": "es"},
                         headers={"User-Agent": USER_AGENT}, timeout=TIMEOUT)
        r.raise_for_status()
        return r.json()
    except (requests.RequestException, ValueError) as exc:
        raise GeocodeError("El buscador de direcciones no responde. Prueba otra vez en un momento.") from exc


def _ask(path: str, params: dict):
    global _last
    key = (path, *sorted(params.items()))
    with _lock:  # de una en una: la caché también evita repetir la que se acaba de hacer
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < CACHE_SECONDS:
            _cache.move_to_end(key)
            return hit[1]
        pause = _last + INTERVAL - time.monotonic()
        if pause > 0:
            time.sleep(pause)
        try:
            data = fetch(path, params)
        finally:
            _last = time.monotonic()
        _cache[key] = (time.time(), data)
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)
        return data


def _view(row: dict) -> dict:
    """{"label" (lo más concreto), "detail" (el resto), "lat", "lon"}."""
    parts = [p.strip() for p in str(row.get("display_name") or "").split(",") if p.strip()]
    label = str(row.get("name") or "").strip()
    if not label:  # una dirección: «Calle Sierpes, 12»
        label = f"{parts[1]}, {parts[0]}" if len(parts) > 1 and parts[0][:1].isdigit() else (parts[0] if parts else "")
    rest = [p for p in parts if p not in label]
    return {"label": label[:200] or "Punto del mapa", "detail": ", ".join(rest)[:300],
            "lat": round(float(row["lat"]), 5), "lon": round(float(row["lon"]), 5)}


def search(query: str) -> list[dict]:
    query = " ".join(query.split())[:QUERY_MAX]
    if len(query) < 2:
        return []
    return [_view(r) for r in _ask("/search", {"q": query, "limit": LIMIT}) or []]


def reverse(lat: float, lon: float) -> dict:
    """El sitio de unas coordenadas, con las coordenadas pedidas (no las de lo que haya más cerca)."""
    lat, lon = round(lat, 4), round(lon, 4)
    row = _ask("/reverse", {"lat": lat, "lon": lon, "zoom": 16})
    if not isinstance(row, dict) or "lat" not in row:  # en el mar o sin datos
        return {"label": f"{lat:.4f}, {lon:.4f}", "detail": "", "lat": lat, "lon": lon}
    return {**_view(row), "lat": lat, "lon": lon}
