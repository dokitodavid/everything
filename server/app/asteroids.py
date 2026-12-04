"""Asteroides reais do JPL Small-Body Database (SBDB).

Seleção: todos com magnitude absoluta H < 15 (os maiores, ~85 mil, incluindo os
planetas anões transnetunianos) + todos os asteroides próximos da Terra (NEOs, ~43 mil).

Os elementos osculadores (heliocêntricos, eclíptica J2000) são convertidos para uma
época comum e guardados como float32: [a(km), e, i, Ω, ω, M0] (ângulos em rad).
"""

from __future__ import annotations

import json
import urllib.parse
import urllib.request

import numpy as np

from .ephemeris import DATA_DIR, JD_UNIX_EPOCH, SECONDS_PER_DAY

SBDB_URL = "https://ssd-api.jpl.nasa.gov/sbdb_query.api"
FIELDS = ["spkid", "full_name", "name", "a", "e", "i", "om", "w", "ma", "epoch", "n", "H", "diameter", "class"]
AU_KM = 149_597_870.7

RAW_FILES = {
    "bright": DATA_DIR / "sbdb_h_lt_15.json",
    "neo": DATA_DIR / "sbdb_neo.json",
}
ELEMENTS_FILE = DATA_DIR / "asteroids_elements.bin"
META_FILE = DATA_DIR / "asteroids_meta.json"

# Classes orbitais do SBDB (ordem = código uint8 enviado ao navegador)
CLASSES = [
    ("IEO", "Atira (interior à Terra)"),
    ("ATE", "Aten"),
    ("APO", "Apollo"),
    ("AMO", "Amor"),
    ("MCA", "Cruzador de Marte"),
    ("IMB", "Cinturão principal interno"),
    ("MBA", "Cinturão principal"),
    ("OMB", "Cinturão principal externo"),
    ("TJN", "Troiano de Júpiter"),
    ("CEN", "Centauro"),
    ("TNO", "Transnetuniano"),
    ("AST", "Outros"),
]
CLASS_INDEX = {c: k for k, (c, _) in enumerate(CLASSES)}
NEO_CLASSES = {"IEO", "ATE", "APO", "AMO"}


def _query(params: dict) -> dict:
    q = {"fields": ",".join(FIELDS), "full-prec": "true", **params}
    url = SBDB_URL + "?" + urllib.parse.urlencode(q)
    with urllib.request.urlopen(url, timeout=600) as r:
        return json.loads(r.read().decode("utf-8"))


def download(force: bool = False) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    queries = {
        "bright": {"sb-kind": "a", "sb-cdata": json.dumps({"AND": ["H|LT|15", "e|LT|1"]})},
        "neo": {"sb-kind": "a", "sb-group": "neo", "sb-cdata": json.dumps({"AND": ["e|LT|1"]})},
    }
    for key, params in queries.items():
        path = RAW_FILES[key]
        if path.exists() and not force:
            continue
        data = _query(params)
        path.write_text(json.dumps(data), encoding="utf-8")


def _num(x) -> float:
    try:
        return float(x)
    except (TypeError, ValueError):
        return np.nan


def build() -> dict:
    """Junta as consultas, converte para época comum e grava binário + metadados."""
    download()
    rows: dict[str, list] = {}
    for path in RAW_FILES.values():
        data = json.loads(path.read_text(encoding="utf-8"))
        idx = {f: k for k, f in enumerate(data["fields"])}
        for row in data["data"]:
            rows[row[idx["spkid"]]] = [row[idx[f]] for f in FIELDS]

    rec = list(rows.values())
    col = {f: k for k, f in enumerate(FIELDS)}
    num = lambda f: np.array([_num(r[col[f]]) for r in rec])  # noqa: E731
    a, e, inc, om, w, ma, epoch, n = (num(f) for f in ("a", "e", "i", "om", "w", "ma", "epoch", "n"))
    diameter, H = num("diameter"), num("H")

    proper = np.array([r[col["name"]] or "" for r in rec], dtype=object)
    ok = np.isfinite(a) & np.isfinite(e) & np.isfinite(ma) & np.isfinite(n) & (a > 0) & (e < 1)
    ok &= proper != "Pluto"  # Plutão já vem da efeméride planetária do JPL
    # época comum: a mais frequente (o SBDB publica quase tudo numa mesma época)
    vals, counts = np.unique(epoch[ok], return_counts=True)
    epoch0 = float(vals[np.argmax(counts)])
    M0 = np.radians(np.mod(ma + n * (epoch0 - epoch), 360.0))

    elems = np.column_stack([a * AU_KM, e, np.radians(inc), np.radians(om), np.radians(w), M0])[ok]
    cls = np.array([CLASS_INDEX.get(r[col["class"]], CLASS_INDEX["AST"]) for r in rec], dtype=np.uint8)[ok]

    order = np.argsort(np.nan_to_num(H[ok], nan=99))  # mais brilhantes primeiro
    elems, cls = elems[order].astype("<f4"), cls[order]
    names = proper[ok][order]
    diam = diameter[ok][order]
    hmag = H[ok][order]
    cls_codes = np.array([r[col["class"]] for r in rec], dtype=object)[ok][order]

    # rótulos: nome próprio e grande (planetas anões e os maiores asteroides)
    big = (np.nan_to_num(hmag, nan=99) <= 4.2) | (np.nan_to_num(diam, nan=0) >= 400)
    named = [
        {
            "index": int(k),
            "name": str(names[k]),
            "H": float(hmag[k]),
            "diameter_km": None if not np.isfinite(diam[k]) else float(diam[k]),
            "class": str(cls_codes[k]),
        }
        for k in np.flatnonzero(big & (names != ""))
    ]
    ELEMENTS_FILE.write_bytes(elems.tobytes() + cls.tobytes())
    meta = {
        "source": "JPL Small-Body Database (SBDB) Query API — elementos osculadores heliocêntricos, eclíptica J2000",
        "selection": "H < 15 (maiores) + todos os NEOs, órbitas elípticas",
        "count": int(len(cls)),
        "epoch_jd_tdb": epoch0,
        "epoch_unix": (epoch0 - JD_UNIX_EPOCH) * SECONDS_PER_DAY,
        "layout": "float32 [a_km, e, i, raan, argp, M0] x count, depois uint8 classe x count",
        "classes": [{"code": c, "label": lbl, "neo": c in NEO_CLASSES} for c, lbl in CLASSES],
        "class_counts": {CLASSES[k][0]: int((cls == k).sum()) for k in range(len(CLASSES))},
        "named": named,
    }
    META_FILE.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    return meta


def load() -> tuple[dict, bytes]:
    if not (META_FILE.exists() and ELEMENTS_FILE.exists()):
        build()
    return json.loads(META_FILE.read_text(encoding="utf-8")), ELEMENTS_FILE.read_bytes()
