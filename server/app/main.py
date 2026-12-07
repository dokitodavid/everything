"""API do Universe.

GET /api/catalog              corpos, orientação, cobertura temporal e referencial
GET /api/ephemeris            estados (binário float64) numa grade de tempos
GET /api/stars/bright         céu real de fundo (Hipparcos, mag <= 6,5), JSON
GET /api/stars/field          céu real compacto (Hipparcos, mag <= 7,5), binário
GET /api/asteroids/meta       metadados dos asteroides (JPL SBDB)
GET /api/asteroids/elements   elementos orbitais dos asteroides (binário)
GET /api/events               eclipses, trânsitos, oposições... num intervalo de tempo
GET /api/textures/manifest    mapas reais disponíveis (e créditos)
GET /api/textures/{arquivo}   um mapa (WebP/PNG)
"""

from __future__ import annotations

import threading
import time
from contextlib import asynccontextmanager

import numpy as np
from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse

from . import asteroids, textures
from .bodies import BODIES
from .ephemeris import Ephemeris, body_axes_ecliptic
from .events import MAX_SPAN_YEARS, EventCatalog
from .stars import load_bright_stars, load_star_field

MAX_SAMPLES = 2001
state: dict = {}
# os endpoints síncronos rodam em várias threads: sem trava, dois pedidos simultâneos logo na
# abertura (o navegador pede metadados e elementos dos asteroides juntos) carregariam tudo duas vezes
_locks = {k: threading.Lock() for k in ("stars", "star_field", "asteroids")}


def _lazy(key: str, loader):
    """Carrega uma vez só; quem chega durante o carregamento espera e reaproveita."""
    if key not in state:
        with _locks[key]:
            if key not in state:
                state[key] = loader()
    return state[key]


def _warm_events(catalog: EventCatalog) -> None:
    """Calcula em segundo plano os eventos da década atual e das vizinhas (~3 s cada)."""
    now = time.time()
    try:
        catalog.between(now - 6 * 31_557_600, now + 12 * 31_557_600)
    except Exception as e:  # noqa: BLE001 — só um pré-aquecimento
        print("eventos: pré-cálculo falhou:", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    eph = Ephemeris()
    state["eph"] = eph
    state["events"] = EventCatalog(eph)
    threading.Thread(target=_warm_events, args=(state["events"],), daemon=True).start()
    yield
    state.clear()


app = FastAPI(title="Universe API", version="0.2.0", lifespan=lifespan)
# Imagens já vêm comprimidas (excluídas por padrão); nível 5 é bem mais rápido que 9 e quase igual.
app.add_middleware(GZipMiddleware, minimum_size=2048, compresslevel=5)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_methods=["GET"],
    allow_headers=["*"],
    expose_headers=["X-Start", "X-Step", "X-Count", "X-Bodies", "X-Names"],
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
    return _lazy("stars", load_bright_stars)


@app.get("/api/stars/field")
def star_field() -> Response:
    """Binário int16 little-endian, 5 por estrela: x, y, z (vetor unitário eclíptico × 32767),
    magnitude V × 1000, B−V × 1000. Cabeçalho X-Names: JSON {índice: nome}."""
    blob, names_json, count = _lazy("star_field", load_star_field)
    return Response(
        content=blob,
        media_type="application/octet-stream",
        headers={"X-Count": str(count), "X-Names": names_json, "Cache-Control": "public, max-age=86400"},
    )


@app.get("/api/events")
def events(
    start: float = Query(..., description="unix seconds UTC"),
    end: float = Query(..., description="unix seconds UTC"),
) -> dict:
    eph: Ephemeris = state["eph"]
    start, end = max(start, eph.start_unix), min(end, eph.end_unix)
    if end < start:
        return {"events": []}
    if end - start > MAX_SPAN_YEARS * 31_557_600:
        raise HTTPException(422, f"intervalo máximo: {MAX_SPAN_YEARS} anos")
    return {"events": state["events"].between(start, end)}


@app.get("/api/textures/manifest")
def textures_manifest() -> dict:
    m = textures.load_manifest()
    if m is None:
        raise HTTPException(404, "texturas não preparadas: rode python -m app.prepare")
    return m


@app.get("/api/textures/{name}")
def texture(name: str) -> FileResponse:
    path = textures.texture_path(name)
    if path is None:
        raise HTTPException(404, "textura não encontrada")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=604800"})


def _asteroids() -> tuple[dict, bytes]:
    return _lazy("asteroids", asteroids.load)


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
