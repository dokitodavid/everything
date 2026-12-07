"""Texturas: a matemática do relevo, a máscara do oceano, o plano B de download e o manifesto gerado.

As três primeiras partes não precisam de dados baixados. A última confere o que `prepare` gerou
(e é pulada se ainda não houver manifesto).
"""
from __future__ import annotations

import numpy as np
import pytest

from app import textures as tx


def _grid(rows: int, cols: int) -> tuple[np.ndarray, np.ndarray]:
    """Latitude e longitude (rad) dos centros das células, na convenção dos mapas
    (linha 0 no polo norte, longitude 0 no centro, leste para a direita)."""
    lat = np.pi / 2 - (np.arange(rows) + 0.5) * np.pi / rows
    lon = (np.arange(cols) + 0.5) * 2 * np.pi / cols - np.pi
    return np.meshgrid(lat, lon, indexing="ij")


# ------------------------------------------------------------------ relevo

def test_slopes_match_analytic_gradient():
    """h = A·sen(λ)·cos(φ): ∂h/∂leste = A·cos(λ)/R e ∂h/∂norte = −A·sen(λ)·sen(φ)/R."""
    R_km, A = 1737.4, 5000.0
    lat, lon = _grid(360, 720)
    h = A * np.sin(lon) * np.cos(lat)
    se, sn = tx.surface_slopes(h, R_km)
    R = R_km * 1000
    ok = np.abs(lat) < np.radians(80)  # longe do polo, onde o leste é limitado de propósito
    np.testing.assert_allclose(se[ok], -A * np.cos(lon[ok]) / R, atol=2e-6)
    np.testing.assert_allclose(sn[ok], A * np.sin(lon[ok]) * np.sin(lat[ok]) / R, atol=2e-6)


def test_slopes_wrap_across_the_antimeridian():
    """A borda esquerda e a direita do mapa são vizinhas (longitude ±180°): a derivada na emenda
    usa as duas, sem degrau. h = A·sen(λ) tem a maior inclinação justamente em ±180°."""
    R_km, A = 3396.19, 1000.0
    lat, lon = _grid(90, 180)
    h = A * np.sin(lon)
    se, _ = tx.surface_slopes(h, R_km)
    eq = 45
    expected = -A * np.cos(lon[eq, [0, -1]]) / (R_km * 1000 * np.cos(lat[eq, 0]))
    np.testing.assert_allclose(se[eq, [0, -1]], expected, rtol=1e-3)


def test_crater_walls_face_the_center():
    """Numa cratera (buraco), a borda leste inclina a normal para o oeste e a borda norte, para o sul:
    as paredes internas encaram o centro."""
    lat, lon = _grid(180, 360)
    d2 = np.degrees(lat) ** 2 + np.degrees(lon) ** 2
    h = -2000.0 * np.exp(-d2 / (2 * 3.0**2))  # cratera de ~3° no ponto (0°, 0°)
    se, sn = tx.surface_slopes(h, 1737.4)
    i_eq, j0 = 90, 180  # equador; coluna logo a leste de 0°
    east_wall = se[i_eq, j0 + 3]  # parede leste da cratera (dentro): sobe para leste
    west_wall = se[i_eq, j0 - 4]
    assert east_wall < 0 < west_wall  # −∂h/∂leste: normal pende para o centro
    north_wall, south_wall = sn[i_eq - 4, j0], sn[i_eq + 3, j0]
    assert north_wall < 0 < south_wall


# ------------------------------------------------------------------ oceano

def test_ocean_mask_separates_sea_land_and_ice():
    rgb = np.array([[[10, 30, 70], [40, 70, 30], [235, 240, 245], [180, 150, 110]]], np.uint8)
    m = tx.ocean_mask(rgb)[0]
    assert m[0] > 0.9  # mar profundo
    assert m[1] < 0.05 and m[2] < 0.05 and m[3] < 0.05  # floresta, gelo, deserto


# ------------------------------------------------------------------ Via Láctea

def test_milky_way_curve():
    """Fundo (abaixo do ponto de preto) vira preto, o branco continua branco, o brilho só cresce
    com a luminância e a cor sobrevive (80%)."""
    gray = np.linspace(0, 1, 101, dtype=np.float32)[:, None].repeat(3, axis=1)
    out = tx.milky_way_curve(gray)
    assert np.all(out[gray[:, 0] <= 0.04] == 0)
    np.testing.assert_allclose(out[-1], 1, atol=1e-6)
    assert np.all(np.diff(out[:, 0]) >= 0)
    red = tx.milky_way_curve(np.array([[0.9, 0.3, 0.2]], np.float32))[0]
    assert red[0] > red[1] > red[2] > 0


# ------------------------------------------------------------------ download

def test_thumbnail_url_and_name():
    url = tx.commons_thumb("Solarsystemscope_texture_8k_mars.jpg")
    assert url == ("https://upload.wikimedia.org/wikipedia/commons/thumb/7/70/"
                   "Solarsystemscope_texture_8k_mars.jpg/3840px-Solarsystemscope_texture_8k_mars.jpg")
    assert tx._thumb_name("sss_8k_mars.jpg") == "sss_8k_mars.3840px.jpg"
    big = [s for s in tx.SOURCES if s.file.startswith(("sss_8k", "sss_4k"))]
    assert big and all(s.thumb for s in big)
    assert all(s.thumb is None for s in tx.SOURCES if s.raw)


def test_rate_limit_falls_back_to_thumbnail(tmp_path, monkeypatch):
    """Original limitado (429 com espera longa) → baixa a miniatura e guarda com outro nome;
    na próxima vez, se o original vier, a miniatura é apagada."""
    jpeg = b"\xff\xd8\xff\xe0" + b"0" * 64
    src = tx.Source("sss_8k_test.jpg", "https://example.org/orig.jpg", "x", thumb="https://example.org/thumb.jpg")
    monkeypatch.setattr(tx, "SOURCES", [src])
    monkeypatch.setattr(tx, "SOURCE_DIR", tmp_path)
    monkeypatch.setattr(tx.time, "sleep", lambda s: None)
    calls: list[str] = []

    def limited(url: str, *a, **k) -> bytes:
        calls.append(url)
        if url.endswith("orig.jpg"):
            raise tx.RateLimited("HTTP 429, pede 600 s de espera")
        return jpeg

    monkeypatch.setattr(tx, "_fetch", limited)
    tx.download_all(verbose=False)
    assert calls == ["https://example.org/orig.jpg", "https://example.org/thumb.jpg"]
    assert (tmp_path / "sss_8k_test.3840px.jpg").exists() and not (tmp_path / "sss_8k_test.jpg").exists()
    assert tx._src("sss_8k_test.jpg").name == "sss_8k_test.3840px.jpg"

    monkeypatch.setattr(tx, "_fetch", lambda url, *a, **k: jpeg)  # o servidor liberou
    tx.download_all(verbose=False)
    assert (tmp_path / "sss_8k_test.jpg").exists() and not (tmp_path / "sss_8k_test.3840px.jpg").exists()
    assert tx._src("sss_8k_test.jpg").name == "sss_8k_test.jpg"


# ------------------------------------------------------------------ manifesto gerado

@pytest.fixture(scope="module")
def manifest():
    m = tx.load_manifest()
    if m is None:
        pytest.skip("texturas ainda não geradas (rode python -m app.prepare)")
    return m


def test_manifest_files_exist(manifest):
    for body, entry in manifest["bodies"].items():
        for key in ("map", "map_4k", "night", "night_4k", "clouds"):
            if key in entry:
                assert tx.texture_path(entry[key]) is not None, f"{body}.{key}: {entry[key]} não existe"
        if "relief" in entry:
            assert tx.texture_path(entry["relief"]["file"]) is not None
            assert 1 < entry["relief"]["scale"] < 1e6
    assert tx.texture_path(manifest["rings"]["saturn"]["file"]) is not None
    assert tx.texture_path(manifest["sky"]["file"]) is not None


def test_manifest_credits_everything_it_uses(manifest):
    used = {e["credit"] for e in manifest["bodies"].values()}
    used |= {e["relief"]["credit"] for e in manifest["bodies"].values() if "relief" in e}
    used |= {manifest["rings"]["saturn"]["credit"], manifest["sky"]["credit"]}
    assert used <= set(manifest["credits"])


def test_saturn_rings_calibration(manifest):
    """O perfil é ajustado por 3 bordas; a 4ª (fim da divisão de Cassini, 122.170 km) é a prova."""
    r = manifest["rings"]["saturn"]
    assert 66_000 < r["inner_km"] < 75_000 and 136_000 < r["outer_km"] < 142_000
    assert max(abs(x) for x in r["check"]["fit_residuals_km"]) < 500
    assert abs(r["check"]["cassini_end_km"] - r["check"]["expected_km"]) < 2500


def test_earth_maps_are_8k_with_4k_fallback(manifest):
    e = manifest["bodies"]["earth"]
    if "map_4k" not in e:
        pytest.skip("manifesto antigo (antes dos mapas 8k)")
    from PIL import Image

    with Image.open(tx.texture_path(e["map"])) as im:
        assert im.size == (8192, 4096) and im.mode == "RGBA"  # alfa = máscara do oceano
    with Image.open(tx.texture_path(e["map_4k"])) as im:
        assert im.size == (4096, 2048)
    assert "clouds" in e and not e.get("clouds_in_night_alpha")
    sizes = manifest["sizes"]
    # leve: a Terra inteira em 4k (primeira visita) cabe em ~4 MB; o 8k só vem de perto
    assert sizes[e["map_4k"]] + sizes[e["night_4k"]] + sizes[e["clouds"]] < 4_500_000
    assert sizes[e["night"]] < 3_000_000
