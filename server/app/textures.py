"""Mapas reais dos corpos e do céu (baixados uma vez por `python -m app.prepare`).

Fontes (todas com licença livre; créditos em /api/textures/manifest e no README):
- Solar System Scope (CC BY 4.0), via Wikimedia Commons: mapas 8k da Terra (dia, noite, nuvens),
  Lua, Marte e Mercúrio; 4k de Júpiter, Saturno e Vênus; 2k de Urano e Netuno; anéis de Saturno.
- NASA / GSFC / LRO LOLA (domínio público, CGI Moon Kit do NASA SVS): elevação da Lua a 16 px/grau.
- NASA / MGS MOLA (domínio público, PDS Geosciences): elevação de Marte a 16 px/grau.
  As elevações viram mapas de declividade: crateras, serras e vulcões no terminador.
- NASA / JHUAPL / SwRI (domínio público): mosaico colorido de Plutão da New Horizons.
- ESA / Gaia / DPAC (CC BY-SA 3.0 IGO): "The colour of the sky from Gaia's Early Data
  Release 3", 1,8 bilhão de estrelas. Vira a Via Láctea de fundo.

O navegador recebe WebP prontos para a GPU, todos na mesma convenção:
equiretangular, longitude 0 no centro (u = 0,5), longitude crescendo para a direita
(leste), norte em cima. O céu vai para o referencial eclíptico J2000, o mesmo da cena.
"""

from __future__ import annotations

import hashlib
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .ephemeris import DATA_DIR, ICRF_TO_ECLIPTIC

TEXTURE_DIR = DATA_DIR / "textures"
SOURCE_DIR = TEXTURE_DIR / "src"
MANIFEST_FILE = TEXTURE_DIR / "manifest.json"
USER_AGENT = "UniverseExplorer/0.2 (educational solar-system viewer; python-urllib)"


def commons(file_name: str) -> str:
    """URL direta de um arquivo do Wikimedia Commons (o caminho vem do MD5 do nome)."""
    name = file_name.replace(" ", "_")
    h = hashlib.md5(name.encode("utf-8")).hexdigest()
    return f"https://upload.wikimedia.org/wikipedia/commons/{h[0]}/{h[:2]}/{urllib.parse.quote(name)}"


THUMB_PX = 3840  # maior largura-padrão de miniatura do Commons (https://w.wiki/GHai)


def commons_thumb(file_name: str, width: int = THUMB_PX) -> str:
    """Miniatura do Commons num tamanho-padrão: é o que o Wikimedia pede para usarmos quando
    limita o download dos originais (HTTP 429 com espera de 10 min)."""
    name = urllib.parse.quote(file_name.replace(" ", "_"))
    h = hashlib.md5(file_name.replace(" ", "_").encode("utf-8")).hexdigest()
    return f"https://upload.wikimedia.org/wikipedia/commons/thumb/{h[0]}/{h[:2]}/{name}/{width}px-{name}"

SSS_CREDIT = "Solar System Scope (solarsystemscope.com), CC BY 4.0"
NH_CREDIT = "NASA / Johns Hopkins APL / Southwest Research Institute (New Horizons), domínio público"
GAIA_CREDIT = "ESA/Gaia/DPAC, CC BY-SA 3.0 IGO (\"The colour of the sky from Gaia's EDR3\")"
LOLA_CREDIT = "NASA/GSFC/LRO LOLA (NASA Scientific Visualization Studio, CGI Moon Kit), domínio público"
MOLA_CREDIT = "NASA/GSFC/MGS MOLA (PDS Geosciences Node), domínio público"
SVS_MOON = "https://svs.gsfc.nasa.gov/vis/a000000/a004700/a004720/"
MOLA_MEGDR = "https://pds-geosciences.wustl.edu/mgs/mgs-m-mola-5-megdr-l3-v1/mgsl_300x/meg016/"
R_MOON_KM = 1737.4
R_MARS_KM = 3396.19

# Matriz ICRS -> galáctico (Hipparcos, ESA 1997, vol. 1, §1.5.3)
ICRS_TO_GALACTIC = np.array([
    [-0.0548755604162154, -0.8734370902348850, -0.4838350155487132],
    [+0.4941094278755837, -0.4448296299600112, +0.7469822444972189],
    [-0.8676661490190047, -0.1980763734312015, +0.4559837761750669],
])

# Estrutura dos anéis de Saturno (km do centro), usada para calibrar a textura.
SATURN_C_INNER_KM = 74_658.0  # borda interna do anel C
SATURN_B_OUTER_KM = 117_580.0  # borda externa do anel B = início da divisão de Cassini
SATURN_A_INNER_KM = 122_170.0  # fim da divisão de Cassini
SATURN_A_OUTER_KM = 136_775.0


@dataclass(frozen=True)
class Source:
    file: str  # nome local em data/textures/src
    url: str
    credit: str
    raw: bool = False  # dados (TIFF, binário PDS), não imagem para conferir pelo cabeçalho
    thumb: str | None = None  # plano B se o servidor limitar o original: miniatura de 3840 px


SOURCES = [
    # obs.: no Commons, "8k_jupiter" e "8k_saturn" têm 4096 px; Urano e Netuno só existem em 2k
    *(Source(f"sss_{n}", commons(f"Solarsystemscope_texture_{n}"), SSS_CREDIT,
             thumb=commons_thumb(f"Solarsystemscope_texture_{n}") if n[:2] in ("8k", "4k") else None) for n in (
        "8k_mercury.jpg", "4k_venus_atmosphere.jpg", "8k_earth_daymap.jpg", "8k_earth_nightmap.jpg",
        "8k_earth_clouds.jpg", "8k_moon.jpg", "8k_mars.jpg", "8k_jupiter.jpg", "8k_saturn.jpg",
        "8k_saturn_ring_alpha.png", "2k_uranus.jpg", "2k_neptune.jpg",
    )),
    Source("lola_ldem_16_uint.tif", SVS_MOON + "ldem_16_uint.tif", LOLA_CREDIT, raw=True),
    Source("mola_megt90n000eb.img", MOLA_MEGDR + "megt90n000eb.img", MOLA_CREDIT, raw=True),
    Source("mola_megt90n000eb.lbl", MOLA_MEGDR + "megt90n000eb.lbl", MOLA_CREDIT, raw=True),
    Source("pluto_newhorizons.jpg", commons("Pluto_color_mapmosaic.jpg"), NH_CREDIT),
    Source("gaia_edr3_sky.jpg",
           commons("The_colour_of_the_sky_from_Gaia’s_Early_Data_Release_3_ESA22358060.jpg"),
           GAIA_CREDIT),
]


class RateLimited(Exception):
    """O servidor pediu uma espera longa demais (o Wikimedia chega a pedir 10 min)."""


def _fetch(url: str, attempts: int = 6, max_wait: float = 90.0) -> bytes:
    """GET com espera educada: o Wikimedia devolve 429 se pedirmos rápido demais."""
    delay = 5.0
    for k in range(attempts):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or k == attempts - 1:
                raise
            wait = float(e.headers.get("Retry-After") or delay)
            if wait > max_wait:
                raise RateLimited(f"HTTP {e.code}, pede {wait:.0f} s de espera") from e
            print(f"    servidor pediu para esperar ({e.code}); tentando de novo em {wait:.0f} s")
            time.sleep(wait)
            delay *= 2
    raise RuntimeError("inalcançável")


def _thumb_name(file: str) -> str:
    stem, dot, ext = file.rpartition(".")
    return f"{stem}.{THUMB_PX}px.{ext}"


def _src(file: str) -> Path:
    """Arquivo de origem: o original se já veio; senão a miniatura de 3840 px."""
    for p in (SOURCE_DIR / file, SOURCE_DIR / _thumb_name(file)):
        if p.exists() and p.stat().st_size > 0:
            return p
    raise FileNotFoundError(SOURCE_DIR / file)


def download_all(verbose: bool = True) -> None:
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    first = True
    for s in SOURCES:
        path = SOURCE_DIR / s.file
        if path.exists() and path.stat().st_size > 0:
            continue
        thumb = SOURCE_DIR / _thumb_name(s.file)
        if not first:
            time.sleep(2.0)
        first = False
        if verbose:
            print(f"  baixando {s.file}...", flush=True)
        try:
            data = _fetch(s.url)
        except RateLimited as e:
            if not s.thumb:
                raise
            if thumb.exists() and thumb.stat().st_size > 0:
                if verbose:
                    print(f"    original limitado pelo servidor ({e}); fica a miniatura de {THUMB_PX} px", flush=True)
                continue
            if verbose:
                print(f"    original limitado pelo servidor ({e}); baixando a miniatura de {THUMB_PX} px", flush=True)
            time.sleep(2.0)
            data, path = _fetch(s.thumb), thumb
        if not s.raw and not (data.startswith(b"\xff\xd8") or data.startswith(b"\x89PNG")):  # JPEG ou PNG
            raise RuntimeError(f"{s.file}: a resposta não é uma imagem ({data[:40]!r})")
        if s.raw and data[:15].lower().startswith((b"<!doctype", b"<html")):
            raise RuntimeError(f"{s.file}: o servidor devolveu uma página, não os dados")
        tmp = path.with_suffix(path.suffix + ".part")
        tmp.write_bytes(data)
        tmp.replace(path)
        if path != thumb and thumb.exists():
            thumb.unlink()  # chegou o original: a miniatura não serve mais


# ---------------------------------------------------------------- processamento

def _image():
    from PIL import Image  # Pillow vem com o matplotlib

    Image.MAX_IMAGE_PIXELS = 200_000_000  # o mapa do Gaia tem 32 Mpx
    return Image


def _save_webp(img, name: str, quality: int = 84, method: int = 6) -> str:
    out = TEXTURE_DIR / name
    # exact: guarda a cor mesmo onde o alfa é 0 (a Terra usa o alfa como máscara do oceano;
    # sem isso o codificador "inventa" a cor da terra firme e aparecem listras)
    tmp = out.with_name(out.name + ".part")
    img.save(tmp, "WEBP", quality=quality, method=method, exact=img.mode == "RGBA")
    tmp.replace(out)  # troca atômica: o servidor nunca entrega um mapa pela metade
    return name


def _resize(img, width: int):
    Image = _image()
    width = min(width, img.width)  # nunca amplia: ampliar só borra (e pesa) sem trazer detalhe
    if img.width == width:
        return img
    return img.resize((width, width // 2), Image.Resampling.LANCZOS)


def ocean_mask(rgb: np.ndarray) -> np.ndarray:
    """Máscara de oceano (0..1) a partir das cores do mapa diurno (Blue Marble).

    O mar é azul escuro e pouco saturado em vermelho; terra, gelo e desertos não.
    """
    r, g, b = (rgb[..., k].astype(np.float32) for k in range(3))
    blue_dominance = b - np.maximum(r, g * 0.85)
    dark = (r + g + b) / 3
    m = np.clip((blue_dominance - 6) / 18, 0, 1) * np.clip((150 - dark) / 40, 0, 1)
    return m


def _earth_day(width: int, name: str) -> str:
    """Terra de dia; o alfa guarda a máscara do oceano (reflexo do Sol, albedo do mar)."""
    Image = _image()
    img = _resize(Image.open(_src("sss_8k_earth_daymap.jpg")).convert("RGB"), width)
    rgb = np.asarray(img)
    mask = (ocean_mask(rgb) * 255).astype(np.uint8)
    rgba = Image.fromarray(np.dstack([rgb, mask]), "RGBA")
    return _save_webp(rgba, name, quality=88)


def _earth_night(width: int, name: str) -> str:
    """Luzes das cidades. (As nuvens já foram no alfa deste mapa: o alfa do WebP é sem perdas e
    as nuvens não comprimem — 21 MB em 8k. Separadas e com perdas, 8k de luzes + 4k de nuvens ≈ 3 MB.)"""
    return _simple("sss_8k_earth_nightmap.jpg", name, width=width, quality=88)


def _earth_clouds(width: int, name: str) -> str:
    """Nuvens em tons de cinza (o shader lê o canal R). 4k basta: nuvem já é macia."""
    Image = _image()
    img = _resize(Image.open(_src("sss_8k_earth_clouds.jpg")).convert("L"), width)
    return _save_webp(img.convert("RGB"), name, quality=80, method=4)


def _simple(src: str, name: str, width: int = 4096, roll_half: bool = False, quality: int = 88) -> str:
    Image = _image()
    img = _resize(Image.open(_src(src)).convert("RGB"), width)
    if roll_half:  # mapa com longitude 180° no centro -> longitude 0 no centro
        arr = np.roll(np.asarray(img), img.width // 2, axis=1)
        img = Image.fromarray(arr)
    return _save_webp(img, name, quality)


# ------------------------------------------------------------------ relevo

def surface_slopes(h_m: np.ndarray, radius_km: float) -> tuple[np.ndarray, np.ndarray]:
    """(−∂h/∂leste, −∂h/∂norte) por diferenças centrais numa grade equiretangular
    (linha 0 no polo norte, longitude crescendo para a direita, alturas em metros)."""
    h = h_m.astype(np.float32)  # 5760×2880: float32 já sobra (e cabe na memória)
    rows, cols = h.shape
    r = radius_km * 1000.0
    dlam, dphi = 2 * np.pi / cols, np.pi / rows
    lat = np.pi / 2 - (np.arange(rows) + 0.5) * dphi
    coslat = np.maximum(np.cos(lat), 0.05)[:, None]  # perto do polo o leste "encolhe": limita
    dh_e = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) / (2 * r * coslat * dlam)
    north, south = np.vstack([h[:1], h[:-1]]), np.vstack([h[1:], h[-1:]])
    dh_n = (north - south) / (2 * r * dphi)
    return -dh_e, -dh_n


def slope_map(h_m: np.ndarray, radius_km: float, width: int, name: str) -> dict:
    """Mapa de declividade (leste, norte) a partir de uma grade de elevação equiretangular.

    Guarda −∂h/∂leste e −∂h/∂norte (adimensionais) em R e G, com 128 = plano: o shader inclina
    a normal da esfera com eles. Declividade é linear, então reduzir a grade (média por área)
    depois de derivar preserva a média — e o mipmap da GPU continua certo.
    """
    Image = _image()
    se, sn = surface_slopes(h_m, radius_km)

    def shrink(a: np.ndarray) -> np.ndarray:
        img = Image.fromarray(a.astype(np.float32), "F")
        return np.asarray(img.resize((width, width // 2), Image.Resampling.BOX))

    se, sn = shrink(se), shrink(sn)
    k = 0.85 / float(np.percentile(np.abs(np.concatenate([se.ravel(), sn.ravel()])), 99.5))
    enc = lambda a: np.clip(np.round(127.5 + 127.5 * np.clip(a * k, -1, 1)), 0, 255).astype(np.uint8)
    rgb = np.dstack([enc(se), enc(sn), np.full(se.shape, 128, np.uint8)])
    _save_webp(Image.fromarray(rgb, "RGB"), name, quality=92)
    return {"file": name, "scale": round(k, 4)}


def _moon_heights() -> np.ndarray:
    """LOLA (CGI Moon Kit): uint16, 16 px/grau. Unidades conferidas pela amplitude conhecida
    do relevo lunar (bacia Antoniadi −9,1 km até o pico Selenean +10,8 km)."""
    Image = _image()
    raw = np.asarray(Image.open(SOURCE_DIR / "lola_ldem_16_uint.tif")).astype(np.float64)
    lo, hi = np.percentile(raw, [0.001, 99.999])
    m_per_unit = 19_900.0 / (hi - lo)
    for unit in (0.5, 1.0):  # meio metro ou metro por unidade
        if abs(m_per_unit / unit - 1) < 0.2:
            m_per_unit = unit
            break
    else:
        raise RuntimeError(f"LOLA: amplitude inesperada ({lo:.0f}..{hi:.0f})")
    return (raw - np.median(raw)) * m_per_unit


def _mars_heights() -> np.ndarray:
    """MOLA MEGDR 16 px/grau: int16 big-endian, metros sobre o areoide, do polo norte para o sul,
    longitude de 0° a 360° leste a partir da borda esquerda (lido do rótulo PDS)."""
    label = (SOURCE_DIR / "mola_megt90n000eb.lbl").read_text(errors="replace")

    def field(key: str) -> str:
        for line in label.splitlines():
            if line.strip().startswith(key):
                return line.split("=", 1)[1].strip().strip('"')
        raise RuntimeError(f"MOLA: rótulo sem {key}")

    rows, cols = int(field("LINES")), int(field("LINE_SAMPLES"))
    if "MSB" not in field("SAMPLE_TYPE") or int(field("SAMPLE_BITS")) != 16:
        raise RuntimeError("MOLA: formato inesperado")
    west = float(field("WESTERNMOST_LONGITUDE").split()[0])
    h = np.fromfile(SOURCE_DIR / "mola_megt90n000eb.img", dtype=">i2", count=rows * cols).reshape(rows, cols)
    # borda esquerda em 0° leste → longitude 0 no centro
    return np.roll(h.astype(np.float64), cols // 2 - int(round(west / 360 * cols)), axis=1)


def _align_relief(h_m: np.ndarray, color_file: str) -> np.ndarray:
    """Confere o meridiano: o relevo sombreado tem de "casar" com o mapa de cor. Testa os
    deslocamentos de 0° e 180° e fica com o que correlaciona mais (a Lua e Marte têm
    feições enormes: mares, bacias, Tharsis)."""
    Image = _image()
    small = np.asarray(Image.fromarray(h_m.astype(np.float32), "F").resize((720, 360), Image.Resampling.BOX))
    col = np.asarray(Image.open(_src(color_file)).convert("L").resize((720, 360), Image.Resampling.BOX))
    col = col.astype(np.float64)
    lat = np.cos(np.radians(90 - (np.arange(360) + 0.5) / 2))[:, None]
    def corr(a, b):
        a = (a - a.mean()) * lat
        b = (b - b.mean()) * lat
        return float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum()))
    c0, c180 = corr(small, col), corr(np.roll(small, 360, axis=1), col)
    if abs(c180) > abs(c0) * 1.5:
        return np.roll(h_m, h_m.shape[1] // 2, axis=1)
    return h_m


def _saturn_rings() -> dict:
    """Perfil radial dos anéis (cor + opacidade) com os raios calibrados por feições reais.

    A textura não diz que raios cobre. Achamos nela três bordas conhecidas (início do anel C,
    fim do anel B = começo da divisão de Cassini, fim do anel A) e ajustamos r = r0 + k·px por
    mínimos quadrados. A quarta borda (fim da divisão de Cassini) fica de conferência.
    """
    from scipy import ndimage

    Image = _image()
    img = np.asarray(Image.open(_src("sss_8k_saturn_ring_alpha.png")).convert("RGBA")).astype(np.float32)
    prof = img.mean(axis=0)  # média das linhas: (largura, 4)
    n = prof.shape[0]
    alpha = ndimage.uniform_filter1d(prof[:, 3] / 255, max(3, n // 290))
    c_inner = int(np.nonzero(alpha > 0.02)[0][0])        # começo do anel C
    a_outer = int(np.nonzero(alpha > 0.35)[0][-1])       # fim do anel A (o anel F, além, é bem mais fraco)
    # divisão de Cassini: o trecho mais longo com opacidade baixa no terço externo, antes do fim do anel A
    low = alpha < 0.55
    best, run_start, best_span = None, None, 0
    for i in range(c_inner + int(0.6 * (a_outer - c_inner)), a_outer):
        if low[i] and run_start is None:
            run_start = i
        if (not low[i] or i == a_outer - 1) and run_start is not None:
            if i - run_start > best_span:
                best, best_span = (run_start, i), i - run_start
            run_start = None
    if best is None:
        raise RuntimeError("não achei a divisão de Cassini na textura dos anéis")
    px = np.array([c_inner, best[0], a_outer], dtype=float)
    km = np.array([SATURN_C_INNER_KM, SATURN_B_OUTER_KM, SATURN_A_OUTER_KM])
    k, r0 = np.polyfit(px, km, 1)
    inner_km, outer_km = r0, r0 + k * (n - 1)
    rgba = np.clip(prof, 0, 255).astype(np.uint8)[None, :, :]
    tmp = TEXTURE_DIR / "saturn_rings.png.part"
    Image.fromarray(rgba, "RGBA").save(tmp, "PNG")
    tmp.replace(TEXTURE_DIR / "saturn_rings.png")
    return {
        "file": "saturn_rings.png",
        "inner_km": round(float(inner_km), 1),
        "outer_km": round(float(outer_km), 1),
        "check": {
            "cassini_end_km": round(float(r0 + k * best[1]), 0),
            "expected_km": SATURN_A_INNER_KM,
            "fit_residuals_km": [round(float(x), 0) for x in (r0 + k * px - km)],
        },
        "credit": SSS_CREDIT,
    }


# ------------------------------------------------------------------ Via Láctea

def hammer(l: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Projeção de Hammer–Aitoff; x ∈ [−1, 1] (positivo = longitude crescente), y ∈ [−1, 1]."""
    lam = (l + np.pi) % (2 * np.pi) - np.pi
    d = np.sqrt(1 + np.cos(b) * np.cos(lam / 2))
    return np.cos(b) * np.sin(lam / 2) / d, np.sin(b) / d


def mollweide(l: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    lam = (l + np.pi) % (2 * np.pi) - np.pi
    th = b.copy()
    for _ in range(12):  # 2θ + sen 2θ = π sen b (Newton; a derivada zera nos polos)
        f = 2 * th + np.sin(2 * th) - np.pi * np.sin(b)
        th = np.clip(th - f / np.maximum(2 + 2 * np.cos(2 * th), 1e-9), -np.pi / 2, np.pi / 2)
    return lam / np.pi * np.cos(th), np.sin(th)


def _ellipse_box(lum: np.ndarray) -> tuple[float, float, float, float]:
    """Centro e semieixos (px) da elipse do céu dentro da imagem."""
    cols = np.nonzero(lum.max(axis=0) > 8)[0]
    rows = np.nonzero(lum.max(axis=1) > 8)[0]
    cx, cy = (cols[0] + cols[-1]) / 2, (rows[0] + rows[-1]) / 2
    return cx, cy, (cols[-1] - cols[0] + 1) / 2, (rows[-1] - rows[0] + 1) / 2


def _sample_bilinear(img: np.ndarray, px: np.ndarray, py: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    px = np.clip(np.nan_to_num(px), 0, w - 1.001)
    py = np.clip(np.nan_to_num(py), 0, h - 1.001)
    x0, y0 = px.astype(np.int32), py.astype(np.int32)
    fx, fy = (px - x0)[..., None], (py - y0)[..., None]
    a = img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx
    b = img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx
    return a * (1 - fy) + b * fy


def _galactic_of_ecliptic_grid(width: int, height: int) -> tuple[np.ndarray, np.ndarray]:
    lon = (np.arange(width) + 0.5) / width * 2 * np.pi - np.pi  # longitude 0 no centro
    lat = np.pi / 2 - (np.arange(height) + 0.5) / height * np.pi
    lon, lat = np.meshgrid(lon, lat)
    ecl = np.stack([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)], axis=-1)
    gal = ecl @ (ICRS_TO_GALACTIC @ ICRF_TO_ECLIPTIC.T).T
    return np.arctan2(gal[..., 1], gal[..., 0]), np.arcsin(np.clip(gal[..., 2], -1, 1))


def _projection_score(lum: np.ndarray, proj, box, star_l: np.ndarray, star_b: np.ndarray) -> float:
    """Brilho médio do mapa nas posições das estrelas brilhantes do Hipparcos ÷ brilho no entorno."""
    cx, cy, ax, ay = box
    x, y = proj(star_l, star_b)
    px, py = cx - x * ax, cy - y * ay  # longitude galáctica cresce para a esquerda
    keep = np.isfinite(px) & np.isfinite(py)
    px, py = px[keep], py[keep]
    on = _sample_bilinear(lum[..., None], px, py)[..., 0]
    off = _sample_bilinear(lum[..., None], px + 6, py + 6)[..., 0]
    return float(np.mean(on) / (np.mean(off) + 1e-6))


def milky_way_curve(rgb: np.ndarray) -> np.ndarray:
    """O mapa do Gaia é uma imagem "esticada" (o fundo de estrelas fracas aparece em toda parte).
    Para virar céu: ponto de preto em 4% da luminância, contraste 1,8 de volta, 80% da cor.
    Linear → linear, em [0, 1]. Feito aqui uma vez, e não a cada pixel de cada quadro no navegador."""
    Y = rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    Yc = (np.clip(Y - 0.04, 0, None) / 0.96) ** 1.8
    c = (0.2 * Y[..., None] + 0.8 * rgb) * (Yc / np.maximum(Y, 1e-4))[..., None]
    return np.clip(c, 0, 1)


def _milky_way(width: int = 4096) -> dict:
    """Reprojeta o céu do Gaia (galáctico, Hammer–Aitoff) para eclíptico equiretangular."""
    from scipy import ndimage

    from .stars import HIPPARCOS_FILE, read_hipparcos

    Image = _image()
    src = np.asarray(Image.open(_src("gaia_edr3_sky.jpg")).convert("RGB")).astype(np.float32)
    lum = src.mean(axis=2)
    box = _ellipse_box(lum)

    # qual projeção? a certa põe as estrelas brilhantes do Hipparcos em cima das do Gaia
    cat = read_hipparcos(HIPPARCOS_FILE)
    ok = np.isfinite(cat["vmag"]) & (cat["vmag"] < 4.5) & np.isfinite(cat["ra"]) & np.isfinite(cat["dec"])
    ra, dec = np.radians(cat["ra"][ok]), np.radians(cat["dec"][ok])
    icrs = np.stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)], axis=-1)
    gal = icrs @ ICRS_TO_GALACTIC.T
    sl, sb = np.arctan2(gal[:, 1], gal[:, 0]), np.arcsin(gal[:, 2])
    scores = {name: _projection_score(lum, f, box, sl, sb) for name, f in (("hammer", hammer), ("mollweide", mollweide))}
    name = max(scores, key=scores.get)
    proj = hammer if name == "hammer" else mollweide

    # tira as estrelas (pontos) e deixa o brilho difuso: abertura morfológica
    glow = np.stack([ndimage.grey_opening(src[..., k], size=(5, 5)) for k in range(3)], axis=-1)

    height = width // 2
    gl, gb = _galactic_of_ecliptic_grid(width, height)
    cx, cy, ax, ay = box
    x, y = proj(gl, gb)
    out = _sample_bilinear(glow, cx - x * ax, cy - y * ay)
    # o fundo do mapa não é preto puro: tira o nível de fundo (percentil 2) e normaliza
    floor = np.percentile(out, 2)
    out = np.clip((out - floor) / (np.percentile(out, 99.9) - floor), 0, 1)
    # x^(1/2,4): a parte de potência da curva sRGB. Escalar o brilho por s escala isso por s^(1/2,4)
    # exatamente, então o navegador chega ao sRGB final com uma multiplicação e uma soma
    enc = milky_way_curve(out) ** (1 / 2.4)
    img = Image.fromarray((enc * 255 + 0.5).astype(np.uint8), "RGB")
    _save_webp(img, "milky_way.webp", quality=82)
    return {
        "file": "milky_way.webp",
        "frame": "ecliptic J2000, equiretangular, longitude 0 no centro, norte em cima",
        "encoding": "power1/2.4 (valor^2,4 = brilho relativo, com ponto de preto e contraste)",
        "projection_detected": name,
        "projection_scores": {k: round(v, 3) for k, v in scores.items()},
        "credit": GAIA_CREDIT,
    }


def mean_linear(name: str) -> float:
    """Refletância média (luminância linear) de um mapa: o navegador calibra o albedo com ela."""
    Image = _image()
    rgb = np.asarray(Image.open(TEXTURE_DIR / name).convert("RGB").resize((256, 128))).astype(np.float64) / 255
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    lat = np.radians(90 - (np.arange(128) + 0.5) / 128 * 180)
    w = np.cos(lat)[:, None]  # peso pela área na esfera
    lum = lin @ np.array([0.2126, 0.7152, 0.0722])
    return float((lum * w).sum() / (w.sum() * lum.shape[1]))


def build(verbose: bool = True) -> dict:
    """Baixa (se preciso) e gera todos os WebP + o manifesto."""
    download_all(verbose)
    TEXTURE_DIR.mkdir(parents=True, exist_ok=True)
    if verbose:
        print("  gerando mapas (8k da Terra, 4k dos outros, relevo da Lua e de Marte)...")
    bodies = {
        "mercury": {"map": _simple("sss_8k_mercury.jpg", "mercury.webp")},
        "venus": {"map": _simple("sss_4k_venus_atmosphere.jpg", "venus.webp")},
        "earth": {
            # 8k para a Terra (o corpo mais visto de perto); 4k de reserva para GPUs menores
            "map": _earth_day(8192, "earth_day.webp"),
            "map_4k": _earth_day(4096, "earth_day_4k.webp"),
            "night": _earth_night(8192, "earth_night.webp"),
            "night_4k": _earth_night(4096, "earth_night_4k.webp"),
            "clouds": _earth_clouds(4096, "earth_clouds.webp"),
            "ocean_in_alpha": True,
        },
        "moon": {"map": _simple("sss_8k_moon.jpg", "moon.webp")},
        "mars": {"map": _simple("sss_8k_mars.jpg", "mars.webp")},
        "jupiter": {"map": _simple("sss_8k_jupiter.jpg", "jupiter.webp")},
        "saturn": {"map": _simple("sss_8k_saturn.jpg", "saturn.webp")},
        "uranus": {"map": _simple("sss_2k_uranus.jpg", "uranus.webp", width=2048)},
        "neptune": {"map": _simple("sss_2k_neptune.jpg", "neptune.webp", width=2048)},
        "pluto": {"map": _simple("pluto_newhorizons.jpg", "pluto.webp", roll_half=True, width=2048)},
    }
    bodies["moon"]["relief"] = slope_map(_align_relief(_moon_heights(), "sss_8k_moon.jpg"), R_MOON_KM, 4096, "moon_relief.webp")
    bodies["moon"]["relief"]["credit"] = LOLA_CREDIT
    bodies["mars"]["relief"] = slope_map(_align_relief(_mars_heights(), "sss_8k_mars.jpg"), R_MARS_KM, 4096, "mars_relief.webp")
    bodies["mars"]["relief"]["credit"] = MOLA_CREDIT
    for v in bodies.values():
        v["credit"] = NH_CREDIT if v is bodies["pluto"] else SSS_CREDIT
        v["mean_linear"] = round(mean_linear(v["map"]), 4)
    manifest = {
        "convention": "equiretangular; longitude 0 no centro (u = 0,5), leste para a direita, norte em cima",
        "bodies": bodies,
        "rings": {"saturn": _saturn_rings()},
        "sky": _milky_way(),
        "credits": sorted({SSS_CREDIT, NH_CREDIT, GAIA_CREDIT, LOLA_CREDIT, MOLA_CREDIT}),
    }
    for f in sorted([*TEXTURE_DIR.glob("*.webp"), *TEXTURE_DIR.glob("*.png")]):
        manifest.setdefault("sizes", {})[f.name] = f.stat().st_size
    tmp = MANIFEST_FILE.with_name(MANIFEST_FILE.name + ".part")
    tmp.write_text(json.dumps(manifest, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(MANIFEST_FILE)
    return manifest


def load_manifest() -> dict | None:
    if MANIFEST_FILE.exists():
        return json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    return None


def texture_path(name: str) -> Path | None:
    """Caminho de um arquivo gerado (só nomes simples, nada fora da pasta)."""
    if "/" in name or "\\" in name or name.startswith("."):
        return None
    p = TEXTURE_DIR / name
    return p if p.is_file() else None
