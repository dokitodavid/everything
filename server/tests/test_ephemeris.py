"""Sanidade física das efemérides: valores conhecidos que qualquer erro de unidade,
referencial ou tempo quebraria."""

from datetime import datetime, timezone

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.bodies import BODIES
from app.main import app

AU_KM = 149_597_870.7
IDX = {b.id: i for i, b in enumerate(BODIES)}


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:
        yield c


def fetch(client, start, step, count):
    r = client.get("/api/ephemeris", params={"start": start, "step": step, "count": count})
    assert r.status_code == 200, r.text
    return np.frombuffer(r.content, dtype="<f8").reshape(len(BODIES), count, 6)


def unix(*args):
    return datetime(*args, tzinfo=timezone.utc).timestamp()


def test_earth_sun_distance_and_speed(client):
    s = fetch(client, unix(2026, 1, 3), 86_400, 1)
    rel = s[IDX["earth"], 0] - s[IDX["sun"], 0]
    dist = np.linalg.norm(rel[:3])
    # Periélio no início de janeiro: ~0,9833 UA, ~30,3 km/s
    assert 0.982 * AU_KM < dist < 0.985 * AU_KM
    assert 30.0 < np.linalg.norm(rel[3:]) < 30.6


def test_moon_distance(client):
    s = fetch(client, unix(2026, 6, 1), 3600, 24 * 30)
    d = np.linalg.norm(s[IDX["moon"], :, :3] - s[IDX["earth"], :, :3], axis=1)
    assert 356_000 < d.min() < 371_000  # perigeu
    assert 404_000 < d.max() < 407_000  # apogeu


def test_planets_near_ecliptic(client):
    s = fetch(client, unix(2026, 12, 3), 86_400, 1)
    for pid in ("mercury", "venus", "mars", "jupiter", "saturn", "neptune"):
        rel = s[IDX[pid], 0, :3] - s[IDX["sun"], 0, :3]
        lat = np.degrees(np.arcsin(rel[2] / np.linalg.norm(rel)))
        assert abs(lat) < 7.5, pid  # inclinações orbitais pequenas


@pytest.mark.parametrize("when", [(1850, 6, 1), (1969, 7, 20, 20, 17), (2149, 6, 1)])
def test_historical_and_future_dates(client, when):
    s = fetch(client, unix(*when), 60, 2)
    d = np.linalg.norm(s[IDX["moon"], 0, :3] - s[IDX["earth"], 0, :3])
    assert 356_000 < d < 407_000


def test_out_of_range(client):
    r = client.get("/api/ephemeris", params={"start": unix(3000, 1, 1), "step": 1, "count": 1})
    assert r.status_code == 422
