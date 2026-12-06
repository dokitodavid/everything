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
    # Órion, Ursa Maior, Sagitário e outras referências do céu
    25336: "Bellatrix", 26311: "Alnilam", 26727: "Alnitak", 25930: "Mintaka", 27366: "Saiph",
    36850: "Castor", 54061: "Dubhe", 53910: "Merak", 67301: "Alkaid", 65378: "Mizar", 62956: "Alioth",
    85927: "Shaula", 90185: "Kaus Australis", 92855: "Nunki", 14576: "Algol", 15863: "Mirfak",
    677: "Alpheratz", 9884: "Hamal", 46390: "Alphard", 57632: "Denebola", 86032: "Rasalhague",
    95947: "Albireo", 100453: "Sadr", 107315: "Enif", 113963: "Markab", 109268: "Alnair",
    100751: "Peacock", 45238: "Miaplacidus", 41037: "Avior", 82273: "Atria", 31681: "Alhena",
    34444: "Wezen", 33579: "Adhara", 25428: "Elnath", 17702: "Alcyone", 72607: "Kochab",
    87833: "Eltanin", 61084: "Gacrux",
}
FIELD_MAG_LIMIT = 7.5
FIELD_EPOCH_YEAR = 2026.0  # o Hipparcos é de J1991,25; aplicamos o movimento próprio até aqui
STAR_FIELD_FILE = DATA_DIR / "star_field.bin"
STAR_FIELD_NAMES = DATA_DIR / "star_field_names.json"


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


def build_star_field(mag_limit: float = FIELD_MAG_LIMIT) -> tuple[bytes, str, int]:
    """Céu compacto para o navegador: ~25 mil estrelas em 10 bytes cada (~250 KB).

    Posições levadas de J1991,25 para FIELD_EPOCH_YEAR com o movimento próprio do Hipparcos
    (Barnard, a mais rápida, anda ~6′ nesse intervalo).
    """
    cat = read_hipparcos(download_hipparcos())
    ok = np.isfinite(cat["vmag"]) & np.isfinite(cat["ra"]) & np.isfinite(cat["dec"]) & (cat["vmag"] <= mag_limit)
    order = np.argsort(cat["vmag"][ok])  # mais brilhantes primeiro
    sel = {k: v[ok][order] for k, v in cat.items()}
    dt = FIELD_EPOCH_YEAR - 1991.25
    dec = sel["dec"] + np.nan_to_num(sel["pmde"]) * dt / 3.6e6
    ra = sel["ra"] + np.nan_to_num(sel["pmra"]) * dt / 3.6e6 / np.cos(np.radians(sel["dec"]))
    ra, dec = np.radians(ra), np.radians(dec)
    icrf = np.vstack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])
    ecl = ICRF_TO_ECLIPTIC @ icrf
    bv = np.where(np.isfinite(sel["bv"]), sel["bv"], 0.65)
    packed = np.empty((ecl.shape[1], 5), dtype="<i2")
    packed[:, :3] = np.round(ecl.T * 32767)
    packed[:, 3] = np.round(sel["vmag"] * 1000)
    packed[:, 4] = np.round(np.clip(bv, -0.5, 3.0) * 1000)
    hip = sel["hip"].astype(int)
    names = {}
    for i, h in enumerate(hip):
        if h in STAR_NAMES:
            if sel["vmag"][i] > 4.5:  # proteção contra número HIP errado na tabela
                print(f"aviso: {STAR_NAMES[h]} (HIP {h}) tem V = {sel['vmag'][i]:.2f}; conferir")
            names[str(i)] = STAR_NAMES[h]
    blob = packed.tobytes()
    names_json = json.dumps(names, ensure_ascii=True, separators=(",", ":"))
    STAR_FIELD_FILE.write_bytes(blob)
    STAR_FIELD_NAMES.write_text(names_json, encoding="utf-8")
    return blob, names_json, int(packed.shape[0])


def load_star_field() -> tuple[bytes, str, int]:
    if STAR_FIELD_FILE.exists() and STAR_FIELD_NAMES.exists():
        blob = STAR_FIELD_FILE.read_bytes()
        return blob, STAR_FIELD_NAMES.read_text(encoding="utf-8"), len(blob) // 10
    return build_star_field()
