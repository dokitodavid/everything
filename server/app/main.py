"""API do Universe.

GET /api/catalog              corpos, orientação, cobertura temporal e referencial
GET /api/ephemeris            estados (binário float64) numa grade de tempos
GET /api/stars/bright         céu real de fundo (Hipparcos, mag <= 6,5)
GET /api/asteroids/meta       metadados dos asteroides (JPL SBDB)
GET /api/asteroids/elements   elementos orbitais dos asteroides (binário)
"""

from __future__ import annotations

from contextlib import asynccontextmanager

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from . import asteroids
from .bodies import BODIES
from .ephemeris import Ephemeris, body_axes_ecliptic
from .stars import load_bright_stars

MAX_SAMPLES = 2001
state: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["eph"] = Ephemeris()
    yield
    state.clear()


app = FastAPI(title="Universe API", version="0.1.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=2048)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_methods=["GET"],
    allow_headers=["*"],
    expose_headers=["X-Start", "X-Step", "X-Count", "X-Bodies"],
)


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}


@app.get("/api/catalog")
def catalog() -> dict:
    eph: Ephemeris = state["eph"]
    bodies = []
    for b in BODIES:
        d = b.to_dict()
        d["pole_ecl"], d["node_ecl"] = body_axes_ecliptic(b)
        bodies.append(d)
    return {
        "frame": "ecliptic J2000, centrado no baricentro do Sistema Solar",
        "units": {"position": "km", "velocity": "km/s", "time": "unix seconds (UTC)"},
        "ephemeris": "JPL DE440s",
        "coverage": {"start_unix": eph.start_unix, "end_unix": eph.end_unix},
        "bodies": bodies,
    }


@app.get("/api/ephemeris")
def ephemeris(
    start: float = Query(..., description="Primeiro instante, unix seconds UTC"),
    step: float = Query(..., gt=0, description="Passo em segundos"),
    count: int = Query(..., ge=1, le=MAX_SAMPLES),
) -> Response:
    """Grade de estados para todos os corpos.

    Corpo binário: float64 little-endian, layout [corpo][amostra][x,y,z,vx,vy,vz].
    A ordem dos corpos vem no cabeçalho X-Bodies (igual a /api/catalog).
    """
    eph: Ephemeris = state["eph"]
    end = start + step * (count - 1)
    if start < eph.start_unix or end > eph.end_unix:
        raise HTTPException(422, f"Fora da cobertura da efeméride ({eph.start_unix:.0f}..{eph.end_unix:.0f})")
    times = start + step * np.arange(count)
    data = eph.states(times).astype("<f8")
    return Response(
        content=data.tobytes(),
        media_type="application/octet-stream",
        headers={
            "X-Start": repr(float(start)),
            "X-Step": repr(float(step)),
            "X-Count": str(count),
            "X-Bodies": ",".join(b.id for b in BODIES),
            "Cache-Control": "public, max-age=86400",
        },
    )


@app.get("/api/stars/bright")
def bright_stars() -> dict:
    if "stars" not in state:
        state["stars"] = load_bright_stars()
    return state["stars"]


def _asteroids() -> tuple[dict, bytes]:
    if "asteroids" not in state:
        state["asteroids"] = asteroids.load()
    return state["asteroids"]


@app.get("/api/asteroids/meta")
def asteroids_meta() -> dict:
    return _asteroids()[0]


@app.get("/api/asteroids/elements")
def asteroids_elements() -> Response:
    """Binário: float32 [a_km, e, i, Ω, ω, M0] x N, depois uint8 classe x N."""
    meta, blob = _asteroids()
    return Response(
        content=blob,
        media_type="application/octet-stream",
        headers={"X-Count": str(meta["count"]), "Cache-Control": "public, max-age=86400"},
    )
