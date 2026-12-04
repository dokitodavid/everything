"""Testes do núcleo C++ (universe_core): Kepler, integrador e validação contra o JPL."""

from datetime import datetime, timezone

import numpy as np
import pytest

uc = pytest.importorskip("universe_core", reason="compile o núcleo: pip install ./core")

from app.bodies import BODIES  # noqa: E402
from app.ephemeris import Ephemeris  # noqa: E402

DAY = 86_400.0
YEAR = 365.25 * DAY
GM_SUN = BODIES[0].gm_km3_s2
IDS = [b.id for b in BODIES]
GM = np.array([b.gm_km3_s2 for b in BODIES])
T0 = datetime(2000, 1, 1, 12, tzinfo=timezone.utc).timestamp()


@pytest.fixture(scope="module")
def eph():
    return Ephemeris()


def test_solve_kepler_residual():
    M = np.linspace(-10, 10, 2001)
    for e in (0.0, 0.1, 0.5, 0.9, 0.99):
        E = uc.solve_kepler(M, e)
        resid = np.angle(np.exp(1j * (E - e * np.sin(E) - M)))  # módulo 2π
        assert np.max(np.abs(resid)) < 1e-12, e


def test_elements_round_trip():
    rng = np.random.default_rng(1)
    for _ in range(200):
        el = dict(a=rng.uniform(5e7, 6e9), e=rng.uniform(0.001, 0.95), i=rng.uniform(0.01, 3.1),
                  raan=rng.uniform(0, 2 * np.pi), argp=rng.uniform(0, 2 * np.pi), M=rng.uniform(0, 2 * np.pi))
        r, v = uc.elements_to_state(**el, mu=GM_SUN)
        back = uc.state_to_elements(r, v, GM_SUN)
        assert back["a"] == pytest.approx(el["a"], rel=1e-9)
        assert back["e"] == pytest.approx(el["e"], abs=1e-9)
        assert back["i"] == pytest.approx(el["i"], abs=1e-9)
        for k in ("raan", "argp", "M"):
            assert np.angle(np.exp(1j * (back[k] - el[k]))) == pytest.approx(0, abs=1e-7), k


def test_batch_propagation_matches_two_body():
    """propagate (em lote, float32) == elements_to_state + Kepler."""
    elems = np.array([[4.1e8, 0.08, 0.18, 1.4, 1.3, 4.8], [2.2e8, 0.45, 0.3, 0.2, 5.0, 0.1]], dtype=np.float32)
    dt = 3.7 * YEAR
    out = uc.propagate(elems, GM_SUN, dt)
    for k, el in enumerate(elems.astype(float)):
        n = np.sqrt(GM_SUN / el[0] ** 3)
        r, _ = uc.elements_to_state(*el[:5], el[5] + n * dt, GM_SUN)
        assert np.linalg.norm(out[k] - r) / np.linalg.norm(r) < 1e-6


def _energy_error_windows(method):
    """Erro de energia máximo nos primeiros e nos últimos 100 anos de 1000."""
    r = np.array([[0.0, 0, 0], [1.496e8, 0, 0]])
    v = np.array([[0.0, 0, 0], [0, 29.78 * 1.1, 0]])  # órbita excêntrica (e ≈ 0,21)
    gm = np.array([GM_SUN, 398600.4])
    sim = uc.NBody(gm, r, v)
    e0 = sim.energy()
    sample = np.concatenate([np.linspace(0, 100, 600), np.linspace(900, 1000, 600)]) * YEAR
    err = []
    for t in sample:
        sim.advance(t - sim.t, 2 * DAY, method)
        err.append(abs((sim.energy() - e0) / e0))
    err = np.array(err)
    return err[:600].max(), err[600:].max()


def test_orbit_batch_warm_start_matches_cold_solution():
    """O caminho rápido (parte da solução anterior) tem que dar o mesmo que resolver do zero."""
    rng = np.random.default_rng(7)
    n = 2000
    elems = np.column_stack([
        rng.uniform(1.5e8, 6e9, n), rng.uniform(0, 0.97, n), rng.uniform(0, 3, n),
        rng.uniform(0, 2 * np.pi, n), rng.uniform(0, 2 * np.pi, n), rng.uniform(0, 2 * np.pi, n),
    ]).astype(np.float32)
    batch = uc.OrbitBatch(elems, GM_SUN)
    for dt in np.concatenate([np.arange(0, 400) * 0.7 * DAY, [5 * YEAR, 5 * YEAR - 3 * DAY]]):
        warm = batch.positions(dt)
        cold = uc.propagate(elems, GM_SUN, dt)
        rel = np.linalg.norm(warm - cold, axis=1) / np.linalg.norm(cold, axis=1)
        assert rel.max() < 1e-6, dt


def test_asteroid_catalog_is_sane():
    from app import asteroids

    if not asteroids.ELEMENTS_FILE.exists():
        pytest.skip("rode python -m app.prepare")
    meta, blob = asteroids.load()
    n = meta["count"]
    elems = np.frombuffer(blob[: n * 24], dtype="<f4").reshape(n, 6)
    assert n > 100_000
    ceres = next(x for x in meta["named"] if x["name"] == "Ceres")
    a_au = elems[ceres["index"], 0] / 149_597_870.7
    assert 2.7 < a_au < 2.8
    # Ceres em 2030: entre o periélio (2,55 UA) e o afélio (2,98 UA)
    pos = uc.propagate(elems[ceres["index"]: ceres["index"] + 1], GM_SUN, 4 * YEAR)
    assert 2.5 < np.linalg.norm(pos[0]) / 149_597_870.7 < 3.0


def test_symplectic_energy_error_does_not_grow():
    early, late = _energy_error_windows(uc.Method.yoshida4)
    assert late < 1.5 * early  # oscila, mas não deriva
    early_rk, late_rk = _energy_error_windows(uc.Method.rk4)
    assert late_rk > 5 * early_rk  # o RK4 deriva com o mesmo passo


def test_mercury_perihelion_precession(eph):
    s = eph.states(np.array([T0]))[:, 0, :]
    im = IDS.index("mercury")
    r = np.array([[0.0, 0, 0], s[im, :3] - s[0, :3]])
    v = np.array([[0.0, 0, 0], s[im, 3:] - s[0, 3:]])
    gm = np.array([GM[0], GM[im]])
    lon = {}
    for gr in (False, True):
        sim = uc.NBody(gm, r, v)
        sim.set_relativity(gr, 0)
        sim.advance(100 * YEAR, 0.05 * DAY, uc.Method.yoshida4)
        p, q = sim.positions(), sim.velocities()
        el = uc.state_to_elements(p[1] - p[0], q[1] - q[0], gm.sum())
        lon[gr] = el["raan"] + el["argp"]
    arcsec = np.degrees(np.angle(np.exp(1j * (lon[True] - lon[False])))) * 3600
    assert arcsec == pytest.approx(42.98, abs=0.3)  # Einstein (1915)


def test_relativity_independent_of_step(eph):
    """O efeito relativístico tem que convergir: não pode depender do passo nem do método."""
    s = eph.states(np.array([T0]))[:, 0, :]
    im = IDS.index("mercury")
    r = np.array([[0.0, 0, 0], s[im, :3] - s[0, :3]])
    v = np.array([[0.0, 0, 0], s[im, 3:] - s[0, 3:]])
    gm = np.array([GM[0], GM[im]])
    diffs = []
    for method, dt in ((uc.Method.yoshida4, 0.05), (uc.Method.leapfrog, 0.005), (uc.Method.rk4, 0.01)):
        pos = []
        for gr in (False, True):
            sim = uc.NBody(gm, r, v)
            sim.set_relativity(gr, 0)
            sim.advance(10 * YEAR, dt * DAY, method)
            pos.append(sim.positions()[1])
        diffs.append(np.linalg.norm(pos[1] - pos[0]))
    assert max(diffs) / min(diffs) < 1.01


def test_solar_system_matches_jpl_for_a_decade(eph):
    times = np.array([10 * YEAR])
    jpl = eph.states(T0 + times)[:, 0, :]
    s = eph.states(np.array([T0]))[:, 0, :]
    sim = uc.NBody(GM, s[:, :3], s[:, 3:])
    sim.set_relativity(True, IDS.index("sun"))
    out = sim.integrate(times, 0.05 * DAY)[0]
    err = np.linalg.norm(out[:, :3] - jpl[:, :3], axis=1)
    for pid in ("mercury", "venus", "earth", "mars", "jupiter", "saturn"):
        assert err[IDS.index(pid)] < 100, (pid, err[IDS.index(pid)])  # km, depois de 10 anos
    assert err[IDS.index("moon")] < 1_000  # sem achatamento da Terra nem marés
