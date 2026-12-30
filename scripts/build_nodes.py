"""Regenera las estaciones de tren y las paradas de bus de `app/data` (los puertos, `ports.csv`, se editan a mano).

    python scripts/build_nodes.py            # las dos
    python scripts/build_nodes.py stations   # solo una

- `stations.csv`: estaciones de alta velocidad, larga y media distancia de los horarios abiertos de Renfe (GTFS,
  https://data.renfe.com, CC BY 4.0), con el código de estación de Renfe. La población sale de su listado de estaciones.
- `stops.csv`: ciudades europeas con parada de la API pública de FlixBus. Código: `B` + el número de la ciudad.
"""
from __future__ import annotations

import csv
import io
import re
import sys
import time
import unicodedata
import zipfile
from pathlib import Path

import requests

DATA = Path(__file__).resolve().parent.parent / "app" / "data"
FIELDS = ["code", "name", "city", "city_code", "country", "keywords"]
GTFS_URL = "https://ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip"
STATIONS_URL = ("https://data.renfe.com/dataset/1146f3f1-e06d-477c-8f74-84f8d0668cf9/resource/"
                "b22cd560-3a2b-45dd-a25d-2406941f6fcc/download/listado_completo_av_ld_md.csv")
CITIES_URL = "https://global.api.flixbus.com/cms/cities"
#: Países de las estaciones de Renfe que no están en España, por el prefijo de su código.
PREFIXES = {"94": "PT", "87": "FR"}
EUROPE = set("AD AL AT BA BE BG CH CZ DE DK EE ES FI FR GB GR HR HU IE IT LT LU LV MC MD ME MK NL NO PL PT RO RS SE "
             "SI SK TR UA XK".split())
#: Ciudades de `places.CITIES` por el nombre que les da FlixBus en castellano.
CITY_CODES = {"Londres": "LON", "París": "PAR", "Milán": "MIL", "Roma": "ROM", "Estocolmo": "STO", "Bucarest": "BUH"}
CAPITALS = {"LON": "GB", "PAR": "FR", "MIL": "IT", "ROM": "IT", "STO": "SE", "BUH": "RO"}


def get(url: str, **params) -> requests.Response:
    r = requests.get(url, params=params, timeout=60, headers={"User-Agent": "trip-watch"})
    r.raise_for_status()
    return r


def write(name: str, rows: list[dict]) -> None:
    with open(DATA / name, "w", encoding="utf-8", newline="") as f:
        out = csv.DictWriter(f, FIELDS, lineterminator="\n")
        out.writeheader()
        out.writerows(rows)
    print(f"{name}: {len(rows)}")


def stations() -> None:
    towns, provinces = {}, set()
    text = get(STATIONS_URL).content.decode("utf-8-sig")
    for line in text.splitlines()[1:]:
        cols = line.split(";")
        if len(cols) >= 9:
            towns[cols[0].strip().zfill(5)] = cols[6].strip()
            if cols[8].strip() == "España":
                provinces.add(cols[7].strip())
    archive = zipfile.ZipFile(io.BytesIO(get(GTFS_URL).content))
    rows = {}
    for raw in csv.DictReader(io.StringIO(archive.read("stops.txt").decode("utf-8-sig"))):
        r = {k.strip(): (v or "").strip() for k, v in raw.items() if k}
        code, name = r["stop_id"], " ".join(r["stop_name"].split())
        if not re.fullmatch(r"\d{5}", code) or not name:
            continue
        country = PREFIXES.get(code[:2], "ES")
        # El listado no trae todas las grandes («Sevilla-Santa Justa») y fuera de España da la oficina postal.
        head = name.split("-")[0].strip()
        town = (towns.get(code) or (head if head in provinces else "")) if country == "ES" else ""
        rows[code] = {"code": code, "name": name, "city": town or name, "city_code": "",
                      "country": country, "keywords": ""}
    write("stations.csv", sorted(rows.values(), key=lambda r: r["code"]))


def stops() -> None:
    rows, offset = {}, 0
    while True:
        page = get(CITIES_URL, language="es", limit=1000, offset=offset).json().get("result") or []
        for c in page:
            if c.get("name") and c.get("country") in EUROPE and "bus" in (c.get("transportation_category") or []):
                name = " ".join(c["name"].split())
                city = CITY_CODES.get(name, "")
                plain = unicodedata.normalize("NFKD", c.get("slug") or "").replace("-", " ")
                rows[c["id"]] = {"code": f"B{c['id']:04d}", "name": name, "city": name,
                                 "city_code": city if CAPITALS.get(city) == c["country"] else "",
                                 "country": c["country"], "keywords": plain}
        offset += 1000
        if len(page) < 1000:
            break
        time.sleep(0.5)
    write("stops.csv", [rows[k] for k in sorted(rows)])


if __name__ == "__main__":
    wanted = sys.argv[1:] or ["stations", "stops"]
    for what in wanted:
        {"stations": stations, "stops": stops}[what]()
