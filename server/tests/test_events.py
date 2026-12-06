"""Eventos reais contra os catálogos publicados (NASA Eclipse Web Site / Espenak; IAU).

Cada evento é procurado numa janela curta em volta da data conhecida, para o teste ser rápido.
Horários em UT (TD − ΔT); as tolerâncias cobrem a diferença de ΔT e a resolução da busca.
"""

from datetime import datetime, timezone

import numpy as np
import pytest

from app import events as ev
from app.bodies import BODY_BY_ID
from app.ephemeris import ICRF_TO_ECLIPTIC, Ephemeris, body_axes_ecliptic

DAY = 86_400.0


@pytest.fixture(scope="module")
def eph():
    return Ephemeris()


def unix(*a) -> float:
    return datetime(*a, tzinfo=timezone.utc).timestamp()


def window(eph, center: float, days: float):
    ts = eph.ts
    return (ts.utc(1970, 1, 1, 0, 0, center - days * DAY), ts.utc(1970, 1, 1, 0, 0, center + days * DAY))


def single(found: list[dict], center: float, max_dt: float) -> dict:
    near = [e for e in found if abs(e["time_unix"] - center) < max_dt]
    assert len(near) == 1, f"esperava 1 evento perto de {datetime.fromtimestamp(center, timezone.utc)}, achei {found}"
    return near[0]


# máximo do eclipse (UT), tipo, |gama|, lat/lon do ponto de máximo
SOLAR = [
    ((2023, 4, 20, 4, 16, 47), "hybrid", 0.3952, -9.6, 125.8),
    ((2023, 10, 14, 17, 59, 32), "annular", 0.3753, 11.4, -83.1),
    ((2024, 4, 8, 18, 17, 20), "total", 0.3431, 25.3, -104.1),
    ((2025, 3, 29, 10, 47, 27), "partial", 1.0405, None, None),
    ((2027, 8, 2, 10, 6, 40), "total", 0.1421, 25.5, 33.2),
    ((2031, 11, 14, 21, 6, 20), "hybrid", 0.3078, -0.6, -137.6),
]


@pytest.mark.parametrize("when,kind,gamma,lat,lon", SOLAR, ids=[f"{w[0]}-{w[1]:02d}-{w[2]:02d}" for w, *_ in SOLAR])
def test_solar_eclipses(eph, when, kind, gamma, lat, lon):
    t = unix(*when)
    e = single(ev.solar_eclipses(eph, *window(eph, t, 20)), t, 2 * DAY)
    assert e["subtype"] == kind
    assert abs(e["time_unix"] - t) < 180, e["time_unix"] - t
    assert e["details"]["gamma"] == pytest.approx(gamma, abs=0.005)
    if lat is not None:
        assert e["details"]["lat_deg"] == pytest.approx(lat, abs=1.0)
        dlon = (e["details"]["lon_deg"] - lon + 180) % 360 - 180
        assert abs(dlon) < 1.0


def test_no_solar_eclipse_at_ordinary_new_moon(eph):
    # lua nova de 2024-05-08: a sombra passa longe da Terra
    t = unix(2024, 5, 8, 3, 22)
    assert ev.solar_eclipses(eph, *window(eph, t, 3)) == []


# máximo (UT), tipo, magnitude umbral
LUNAR = [
    ((2022, 11, 8, 10, 59, 11), "total", 1.359),
    ((2025, 3, 14, 6, 58, 43), "total", 1.178),
    ((2025, 9, 7, 18, 11, 48), "total", 1.362),
    ((2023, 10, 28, 20, 14, 5), "partial", 0.122),
]


@pytest.mark.parametrize("when,kind,mag", LUNAR, ids=[f"{w[0]}-{w[1]:02d}-{w[2]:02d}" for w, *_ in LUNAR])
def test_lunar_eclipses(eph, when, kind, mag):
    t = unix(*when)
    e = single(ev.lunar_eclipses(eph, *window(eph, t, 10)), t, 2 * DAY)
    assert e["subtype"] == kind
    assert abs(e["time_unix"] - t) < 240, e["time_unix"] - t
    assert e["details"]["umbral_magnitude"] == pytest.approx(mag, abs=0.02)


# trânsito (UT do máximo), planeta, separação mínima do centro do Sol (minutos de arco)
TRANSITS = [
    ((2012, 6, 6, 1, 29, 36), "venus", 9.24),
    ((2019, 11, 11, 15, 19, 48), "mercury", 1.27),
    ((2032, 11, 13, 8, 54, 7), "mercury", 9.53),
]


@pytest.mark.parametrize("when,planet,sep", TRANSITS, ids=[f"{w[0]}-{p}" for w, p, _ in TRANSITS])
def test_transits(eph, when, planet, sep):
    t = unix(*when)
    found = [e for e in ev.transits(eph, *window(eph, t, 15)) if e["subtype"] == planet]
    e = single(found, t, 2 * DAY)
    assert abs(e["time_unix"] - t) < 300, e["time_unix"] - t
    assert e["details"]["min_separation_arcmin"] == pytest.approx(sep, abs=0.3)


def test_inferior_conjunction_without_transit(eph):
    # Mercúrio em conjunção inferior em 2024-04-11, mas ~4,6° ao norte do Sol: sem trânsito
    t = unix(2024, 4, 11, 22)
    assert [e for e in ev.transits(eph, *window(eph, t, 10)) if e["subtype"] == "mercury"] == []


def test_great_conjunction_2020(eph):
    t = unix(2020, 12, 21, 18)
    e = single(ev.great_conjunctions(eph, *window(eph, t, 60)), t, 2 * DAY)
    assert 0.095 < e["details"]["separation_deg"] < 0.11


@pytest.mark.parametrize("when,planet,dist", [
    ((2025, 1, 16, 2, 32), "mars", 0.642),
    ((2025, 9, 21, 5, 46), "saturn", 8.55),
    ((2026, 1, 10, 8, 41), "jupiter", 4.23),
], ids=["mars-2025", "saturn-2025", "jupiter-2026"])
def test_oppositions(eph, when, planet, dist):
    t = unix(*when)
    found = [e for e in ev.oppositions(eph, *window(eph, t, 20)) if e["subtype"] == planet]
    e = single(found, t, 2 * DAY)
    assert abs(e["time_unix"] - t) < 0.25 * DAY
    assert e["details"]["distance_au"] == pytest.approx(dist, abs=0.02)


def test_saturn_ring_plane_crossings_2025(eph):
    t = unix(2025, 4, 15)
    found = ev.saturn_ring_plane(eph, *window(eph, t, 60))
    earth = [e for e in found if e["subtype"] == "earth"]
    sun = [e for e in found if e["subtype"] == "sun"]
    # a Terra cruza o plano dos anéis em 23/3/2025; o Sol (equinócio de Saturno) em 6/5/2025
    assert len(earth) == 1 and abs(earth[0]["time_unix"] - unix(2025, 3, 23, 12)) < 2 * DAY
    assert len(sun) == 1 and abs(sun[0]["time_unix"] - unix(2025, 5, 6, 12)) < 2 * DAY


def test_catalog_between_is_sorted_and_deduplicated(eph):
    cat = ev.EventCatalog(eph)
    start, end = unix(2024, 1, 1), unix(2025, 12, 31)
    found = cat.between(start, end)
    times = [e["time_unix"] for e in found]
    assert times == sorted(times)
    assert all(start <= x <= end for x in times)
    assert len({(e["type"], round(e["time_unix"])) for e in found}) == len(found)
    kinds = {(e["type"], e["subtype"]) for e in found}
    assert ("solar_eclipse", "total") in kinds  # 8/4/2024
    assert ("lunar_eclipse", "total") in kinds  # 14/3/2025 e 7/9/2025
    assert ("ring_plane", "earth") in kinds


# ------------------------------------------------------------------ orientação dos corpos

def test_earth_prime_meridian_matches_sidereal_time():
    """O nó do equador da Terra fica em α = 90° (convenção IAU para o polo no polo celeste);
    somado a W, dá a ascensão reta de Greenwich = tempo sideral. Um nó errado gira o planeta
    inteiro (os mapas apareciam 90° fora do lugar)."""
    earth = BODY_BY_ID["earth"]
    pole, node = (np.array(v) for v in body_axes_ecliptic(earth))
    assert abs(pole @ node) < 1e-12
    node_icrf = ICRF_TO_ECLIPTIC.T @ node
    assert np.degrees(np.arctan2(node_icrf[1], node_icrf[0])) == pytest.approx(90.0, abs=1e-9)
    # J2000.0: W = 190,147° → Greenwich em α = 280,147°; GMST = 280,4606°
    assert (90.0 + earth.w0_deg) % 360 == pytest.approx(280.4606, abs=0.5)


@pytest.mark.parametrize("body_id", ["mars", "jupiter", "saturn", "moon"])
def test_body_node_lies_on_celestial_equator(body_id):
    pole, node = (np.array(v) for v in body_axes_ecliptic(BODY_BY_ID[body_id]))
    node_icrf = ICRF_TO_ECLIPTIC.T @ node
    assert abs(node_icrf[2]) < 1e-12  # o nó está no equador celeste
    assert abs(pole @ node) < 1e-12
    assert np.linalg.norm(node) == pytest.approx(1.0)
