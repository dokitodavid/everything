"""Céu de fundo real: estrelas do catálogo Hipparcos (ESA, 1997) até magnitude 6,5.

O catálogo completo (~118 mil estrelas, com paralaxe e movimento próprio) é baixado
do VizieR e guardado em data/hipparcos_main.tsv — ele será a base da fase 3
(vizinhança estelar em 3D).
"""

from __future__ import annotations

import json
import urllib.request
from pathlib import Path

import numpy as np

from .ephemeris import DATA_DIR, ICRF_TO_ECLIPTIC

HIPPARCOS_FILE = DATA_DIR / "hipparcos_main.tsv"
BRIGHT_STARS_FILE = DATA_DIR / "bright_stars.json"
MAG_LIMIT = 6.5

# O VizieR tem espelhos; tentamos em ordem.
VIZIER_MIRRORS = [
    "https://vizier.cds.unistra.fr",
    "https://vizier.cfa.harvard.edu",
    "https://vizier.iucaa.in",
]
VIZIER_QUERY = (
    "/viz-bin/asu-tsv?-source=I/239/hip_main"
    "&-out=HIP,Vmag,RAICRS,DEICRS,Plx,pmRA,pmDE,B-V&-out.max=unlimited"
)

# Nomes próprios (IAU WGSN) de algumas estrelas brilhantes, por número HIP.
STAR_NAMES = {
    32349: "Sirius", 30438: "Canopus", 71683: "Rigil Kentaurus", 69673: "Arcturus",
    91262: "Vega", 24608: "Capella", 24436: "Rigel", 37279: "Procyon",
    7588: "Achernar", 27989: "Betelgeuse", 68702: "Hadar", 97649: "Altair",
    60718: "Acrux", 21421: "Aldebaran", 80763: "Antares", 65474: "Spica",
    37826: "Pollux", 113368: "Fomalhaut", 102098: "Deneb", 62434: "Mimosa",
    49669: "Regulus", 11767: "Polaris",
}


def download_hipparcos(path: Path = HIPPARCOS_FILE) -> Path:
    if path.exists():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    errors = []
    for mirror in VIZIER_MIRRORS:
        url = mirror + VIZIER_QUERY
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                text = r.read().decode("utf-8", "replace")
            if "HIP\tVmag" not in text:
                raise ValueError("resposta sem tabela")
            path.write_text(text, encoding="utf-8")
            return path
        except Exception as e:  # noqa: BLE001 — tenta o próximo espelho
            errors.append(f"{mirror}: {e}")
    raise RuntimeError("Não foi possível baixar o Hipparcos:\n" + "\n".join(errors))


def read_hipparcos(path: Path = HIPPARCOS_FILE) -> dict[str, np.ndarray]:
    """Lê o TSV do VizieR. Campos vazios viram NaN."""
    rows = []
    header_seen = 0
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        if header_seen < 3:  # nomes, unidades, tracejado
            header_seen += 1
            continue
        rows.append([float(c) if c.strip() else np.nan for c in line.split("\t")])
    arr = np.array(rows)
    names = ["hip", "vmag", "ra", "dec", "plx", "pmra", "pmde", "bv"]
    return {n: arr[:, i] for i, n in enumerate(names)}


def build_bright_stars() -> dict:
    cat = read_hipparcos(download_hipparcos())
    ok = np.isfinite(cat["vmag"]) & np.isfinite(cat["ra"]) & np.isfinite(cat["dec"])
    ok &= cat["vmag"] <= MAG_LIMIT
    hip = cat["hip"][ok].astype(int)
    ra, dec = np.radians(cat["ra"][ok]), np.radians(cat["dec"][ok])
    bv = np.where(np.isfinite(cat["bv"][ok]), cat["bv"][ok], 0.65)  # sem cor: assume tipo solar
    plx = cat["plx"][ok]

    icrf = np.vstack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])
    ecl = ICRF_TO_ECLIPTIC @ icrf

    catalog = {
        "source": "Hipparcos Main Catalogue (ESA 1997), VizieR I/239",
        "frame": "ecliptic J2000 (unit vectors)",
        "mag_limit": MAG_LIMIT,
        "count": int(hip.size),
        "hip": hip.tolist(),
        "x": np.round(ecl[0], 6).tolist(),
        "y": np.round(ecl[1], 6).tolist(),
        "z": np.round(ecl[2], 6).tolist(),
        "mag": np.round(cat["vmag"][ok], 2).tolist(),
        "bv": np.round(bv, 3).tolist(),
        "parallax_mas": [None if not np.isfinite(p) else round(float(p), 2) for p in plx],
        "names": {str(h): STAR_NAMES[h] for h in hip.tolist() if h in STAR_NAMES},
    }
    BRIGHT_STARS_FILE.write_text(json.dumps(catalog), encoding="utf-8")
    return catalog


def load_bright_stars() -> dict:
    if BRIGHT_STARS_FILE.exists():
        return json.loads(BRIGHT_STARS_FILE.read_text(encoding="utf-8"))
    return build_bright_stars()
