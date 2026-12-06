"""Efemérides reais a partir do kernel JPL DE440s (via Skyfield).

Saída: estados (posição em km, velocidade em km/s) no referencial
**eclíptico J2000, centrado no baricentro do Sistema Solar**.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from skyfield.api import Loader

from .bodies import BODIES, Body

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
EPHEMERIS_FILE = "de440s.bsp"  # ~32 MB, cobre 1849–2150

JD_UNIX_EPOCH = 2440587.5
SECONDS_PER_DAY = 86_400.0

# Obliquidade da eclíptica em J2000 (IAU 1976): 84381.448"
_EPS = np.radians(84381.448 / 3600.0)
ICRF_TO_ECLIPTIC = np.array([
    [1.0, 0.0, 0.0],
    [0.0, np.cos(_EPS), np.sin(_EPS)],
    [0.0, -np.sin(_EPS), np.cos(_EPS)],
])


def radec_to_unit(ra_deg: float, dec_deg: float) -> np.ndarray:
    ra, dec = np.radians(ra_deg), np.radians(dec_deg)
    return np.array([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])


def body_axes_ecliptic(body: Body) -> tuple[list[float], list[float]]:
    """Polo norte e nó ascendente do equador do corpo (origem de W), no eclíptico J2000."""
    pole = radec_to_unit(body.pole_ra_deg, body.pole_dec_deg)
    node = np.cross([0.0, 0.0, 1.0], pole)
    n = np.linalg.norm(node)
    if n < 1e-12:
        # polo sobre o polo celeste (a Terra no modelo IAU): o nó do equador fica em α0 + 90°
        ra = np.radians(body.pole_ra_deg + 90.0)
        node = np.array([np.cos(ra), np.sin(ra), 0.0])
    else:
        node = node / n
    return (ICRF_TO_ECLIPTIC @ pole).tolist(), (ICRF_TO_ECLIPTIC @ node).tolist()


class Ephemeris:
    def __init__(self, data_dir: Path = DATA_DIR):
        data_dir.mkdir(parents=True, exist_ok=True)
        self._load = Loader(str(data_dir), verbose=False)
        self.ts = self._load.timescale()
        self.kernel = self._load(EPHEMERIS_FILE)
        self.targets = [self.kernel[b.naif] for b in BODIES]

        segs = [s.spk_segment for s in self.kernel.segments]
        start_jd = max(s.start_jd for s in segs)
        end_jd = min(s.end_jd for s in segs)
        # margem de 2 dias para cobrir TDB vs UTC e a interpolação do cliente
        self.start_unix = (start_jd - JD_UNIX_EPOCH + 2) * SECONDS_PER_DAY
        self.end_unix = (end_jd - JD_UNIX_EPOCH - 2) * SECONDS_PER_DAY

    def states(self, unix_seconds: np.ndarray) -> np.ndarray:
        """Retorna array (n_corpos, n_tempos, 6) com [x, y, z, vx, vy, vz]."""
        secs = np.atleast_1d(np.asarray(unix_seconds, dtype=float))
        t = self.ts.utc(1970, 1, 1, 0, 0, secs)
        out = np.empty((len(self.targets), secs.size, 6))
        for i, target in enumerate(self.targets):
            p = target.at(t)
            out[i, :, :3] = (ICRF_TO_ECLIPTIC @ p.position.km).T
            out[i, :, 3:] = (ICRF_TO_ECLIPTIC @ p.velocity.km_per_s).T
        return out
