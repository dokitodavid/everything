"""Eventos astronômicos reais, calculados a partir da efeméride JPL DE440s.

- Eclipses solares: para cada lua nova, a menor distância entre o eixo da sombra da Lua e o
  centro da Terra (o "gama"). Os cones de umbra e penumbra dizem se o eclipse é total, anular,
  híbrido ou parcial, e onde fica o ponto de eclipse máximo.
- Eclipses lunares: `skyfield.eclipselib` (sombra da Terra com o aumento atmosférico usual).
- Trânsitos de Mercúrio e Vênus: conjunções inferiores em que o planeta passa sobre o disco do Sol.
- Oposições de Marte, Júpiter e Saturno; grandes conjunções Júpiter–Saturno; a Terra e o Sol
  cruzando o plano dos anéis de Saturno.

Tudo geocêntrico. Os horários batem com os catálogos da NASA (Espenak) em ~1 minuto; os testes
conferem eventos conhecidos.
"""

from __future__ import annotations

import threading
from datetime import timezone
from functools import lru_cache

import numpy as np
from skyfield import almanac, eclipselib
from skyfield.framelib import ecliptic_frame
from skyfield.positionlib import Geocentric
from skyfield.searchlib import find_discrete, find_minima
from skyfield.toposlib import wgs84

from .bodies import BODY_BY_ID
from .ephemeris import Ephemeris, radec_to_unit

AU_KM = 149_597_870.7
R_SUN = 695_700.0
R_MOON = 1_737.4
R_EARTH = 6_378.137
BLOCK_YEARS = 10
MAX_SPAN_YEARS = 60


def _unix(t) -> float:
    return t.utc_datetime().replace(tzinfo=timezone.utc).timestamp()


def _fmt_latlon(lat: float, lon: float) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "L" if lon >= 0 else "O"
    return f"{abs(lat):.1f}° {ns}, {abs(lon):.1f}° {ew}".replace(".", ",")


def _num(x: float, d: int = 2) -> str:
    return f"{x:.{d}f}".replace(".", ",")


# ------------------------------------------------------------------ eclipses solares

def _shadow_geometry(k, t):
    """Geometria do eixo da sombra da Lua em relação ao centro da Terra (ICRS, km)."""
    earth, moon, sun = k["earth"], k["moon"], k["sun"]
    s = (sun - earth).at(t).position.km
    m = (moon - earth).at(t).position.km
    ms = m - s
    D = np.linalg.norm(ms, axis=0)
    u = ms / D  # direção do eixo: do Sol, passando pela Lua, para longe
    L = -(m * u).sum(axis=0)  # distância da Lua ao plano fundamental (que passa pelo centro da Terra)
    foot = m + u * L  # pé da perpendicular do centro da Terra ao eixo
    d = np.linalg.norm(foot, axis=0)
    return {"d": d, "L": L, "D": D, "u": u, "m": m, "foot": foot}


def _umbra_radius(L, D):
    """Raio da umbra a uma distância L atrás da Lua (negativo = antumbra, eclipse anular)."""
    return R_MOON * (1 - L * (R_SUN - R_MOON) / (D * R_MOON))


def _penumbra_radius(L, D):
    return R_MOON + L * (R_SUN + R_MOON) / D


def solar_eclipses(eph: Ephemeris, t0, t1) -> list[dict]:
    k, ts = eph.kernel, eph.ts
    tn, phase = find_discrete(t0, t1, almanac.moon_phases(k))
    new = tn[phase == 0]
    if len(new) == 0:
        return []
    # 1ª passada: ±12 h em passos de 5 min ao redor de cada lua nova
    offs = np.linspace(-0.5, 0.5, 289)
    g = _shadow_geometry(k, ts.tt_jd((new.tt[:, None] + offs[None, :]).ravel()))
    d = g["d"].reshape(len(new), -1)
    best = d.argmin(axis=1)
    out = []
    for j, tc in enumerate(new.tt):
        if d[j, best[j]] > R_EARTH + 8_000:  # longe demais até para a penumbra
            continue
        # 2ª passada: ±6 min em passos de 2 s
        t_mid = tc + offs[best[j]]
        fine = ts.tt_jd(t_mid + np.linspace(-6, 6, 361) / 1440)
        gf = _shadow_geometry(k, fine)
        i = int(gf["d"].argmin())
        dm, L, D = gf["d"][i], gf["L"][i], gf["D"][i]
        r_pen = _penumbra_radius(L, D)
        if dm > R_EARTH + r_pen:
            continue
        r_um_plane = _umbra_radius(L, D)
        m, u, foot = gf["m"][:, i], gf["u"][:, i], gf["foot"][:, i]
        if dm < R_EARTH:  # o eixo atinge a Terra: eclipse central
            depth = np.sqrt(R_EARTH**2 - dm**2)
            p = foot - u * depth  # ponto de entrada do eixo na superfície (lado da Lua)
            r_um_point = _umbra_radius(L - depth, D)
            if r_um_point > 0:
                kind = "hybrid" if r_um_plane < 0 else "total"
            else:
                kind = "annular"
        else:
            p = foot / dm * R_EARTH
            r_um_point = r_um_plane
            kind = ("total" if r_um_plane > 0 else "annular") if dm < R_EARTH + abs(r_um_plane) else "partial"
        tt = fine[i]
        lat, lon = wgs84.latlon_of(Geocentric(p / AU_KM, t=tt))
        names = {"total": "total", "annular": "anular", "hybrid": "híbrido", "partial": "parcial"}
        out.append({
            "type": "solar_eclipse",
            "subtype": kind,
            "time_unix": _unix(tt),
            "title": f"Eclipse solar {names[kind]}",
            "subtitle": f"máximo em {_fmt_latlon(lat.degrees, lon.degrees)} · gama {_num(dm / R_EARTH, 3)}",
            "focus": "earth",
            "details": {
                "gamma": round(float(dm / R_EARTH), 4),
                "lat_deg": round(float(lat.degrees), 2),
                "lon_deg": round(float(lon.degrees), 2),
                "umbra_radius_km": round(float(r_um_point), 1),
            },
        })
    return out


# ------------------------------------------------------------------ eclipses lunares

def lunar_eclipses(eph: Ephemeris, t0, t1) -> list[dict]:
    t, y, details = eclipselib.lunar_eclipses(t0, t1, eph.kernel)
    names = {0: ("penumbral", "penumbral"), 1: ("partial", "parcial"), 2: ("total", "total")}
    out = []
    for i, ti in enumerate(t):
        kind, nome = names[int(y[i])]
        um = float(details["umbral_magnitude"][i])
        pm = float(details["penumbral_magnitude"][i])
        out.append({
            "type": "lunar_eclipse",
            "subtype": kind,
            "time_unix": _unix(ti),
            "title": f"Eclipse lunar {nome}",
            "subtitle": f"magnitude umbral {_num(um, 3)}" if um > 0 else f"magnitude penumbral {_num(pm, 3)}",
            "focus": "moon",
            "details": {"umbral_magnitude": round(um, 4), "penumbral_magnitude": round(pm, 4)},
        })
    return out


# ------------------------------------------------------------ conjunções e oposições

def _elongation_side(k, target):
    earth, sun = k["earth"], k["sun"]

    def f(t):
        e = earth.at(t)
        _, lon_p, _ = e.observe(target).apparent().frame_latlon(ecliptic_frame)
        _, lon_s, _ = e.observe(sun).apparent().frame_latlon(ecliptic_frame)
        return ((lon_p.degrees - lon_s.degrees) % 360.0) < 180.0

    f.step_days = 2.0
    return f


def _separation(k, a, b, t):
    e = k["earth"].at(t)
    return e.observe(a).apparent().separation_from(e.observe(b).apparent()).radians


def transits(eph: Ephemeris, t0, t1) -> list[dict]:
    k, ts = eph.kernel, eph.ts
    out = []
    for pid, naif, nome in (("mercury", 199, "Mercúrio"), ("venus", 299, "Vênus")):
        planet, sun, earth = k[naif], k["sun"], k["earth"]
        tc, _ = find_discrete(t0, t1, _elongation_side(k, planet))
        if len(tc) == 0:
            continue
        dp = earth.at(tc).observe(planet).distance().km
        ds = earth.at(tc).observe(sun).distance().km
        sep = _separation(k, planet, sun, tc)
        for j in np.nonzero((dp < ds) & (sep < np.radians(1.0)))[0]:
            grid = ts.tt_jd(tc[j].tt + np.linspace(-0.6, 0.6, 1729))  # passos de 1 min
            s = _separation(k, planet, sun, grid)
            i = int(s.argmin())
            r_sun = np.arcsin(R_SUN / earth.at(grid[i]).observe(sun).distance().km)
            r_p = np.arcsin(BODY_BY_ID[pid].radius_km / earth.at(grid[i]).observe(planet).distance().km)
            if s[i] >= r_sun + r_p:
                continue
            out.append({
                "type": "transit",
                "subtype": pid,
                "time_unix": _unix(grid[i]),
                "title": f"Trânsito de {nome}",
                "subtitle": f"passa a {_num(np.degrees(s[i]) * 60, 1)}′ do centro do Sol (raio solar: {_num(np.degrees(r_sun) * 60, 1)}′)",
                "focus": "sun",
                "target": pid,
                "details": {
                    "min_separation_arcmin": round(float(np.degrees(s[i]) * 60), 2),
                    "sun_radius_arcmin": round(float(np.degrees(r_sun) * 60), 2),
                    "planet_diameter_arcsec": round(float(np.degrees(2 * r_p) * 3600), 1),
                },
            })
    return out


def oppositions(eph: Ephemeris, t0, t1) -> list[dict]:
    k = eph.kernel
    out = []
    for pid, key, nome in (("mars", "mars barycenter", "Marte"), ("jupiter", "jupiter barycenter", "Júpiter"),
                           ("saturn", "saturn barycenter", "Saturno")):
        target = k[key]
        tc, _ = find_discrete(t0, t1, _elongation_side(k, target))
        if len(tc) == 0:
            continue
        elong = np.degrees(_separation(k, target, k["sun"], tc))
        dist_au = k["earth"].at(tc).observe(target).distance().au
        for j in np.nonzero(elong > 90)[0]:
            great = pid == "mars" and dist_au[j] < 0.385
            out.append({
                "type": "opposition",
                "subtype": pid,
                "time_unix": _unix(tc[j]),
                "title": f"{'Grande oposição' if great else 'Oposição'} de {nome}",
                "subtitle": f"{_num(dist_au[j], 3)} UA da Terra · o planeta nasce ao pôr do Sol, disco todo iluminado",
                "focus": pid,
                "details": {"distance_au": round(float(dist_au[j]), 4)},
            })
    return out


def great_conjunctions(eph: Ephemeris, t0, t1) -> list[dict]:
    k = eph.kernel
    jup, sat = k["jupiter barycenter"], k["saturn barycenter"]

    def sep_deg(t):
        return np.degrees(_separation(k, jup, sat, t))

    sep_deg.step_days = 10.0
    tm, val = find_minima(t0, t1, sep_deg)
    out = []
    for ti, v in zip(tm, val):
        if v > 1.5:
            continue
        out.append({
            "type": "conjunction",
            "subtype": "jupiter-saturn",
            "time_unix": _unix(ti),
            "title": "Grande conjunção Júpiter–Saturno",
            "subtitle": f"separação mínima de {_num(v, 2)}° vista da Terra",
            "focus": "jupiter",
            "target": "saturn",
            "details": {"separation_deg": round(float(v), 3)},
        })
    return out


def saturn_ring_plane(eph: Ephemeris, t0, t1) -> list[dict]:
    k = eph.kernel
    s = BODY_BY_ID["saturn"]
    pole = radec_to_unit(s.pole_ra_deg, s.pole_dec_deg)
    saturn = k["saturn barycenter"]
    out = []
    for who, obj, title, sub in (
        ("earth", k["earth"], "Anéis de Saturno de perfil",
         "a Terra cruza o plano dos anéis: vistos daqui, eles quase somem"),
        ("sun", k["sun"], "Equinócio de Saturno",
         "o Sol cruza o plano dos anéis: eles ficam escuros e projetam sombras finas"),
    ):
        def side(t, obj=obj):
            return ((obj - saturn).at(t).position.km * pole[:, None]).sum(axis=0) > 0

        side.step_days = 5.0
        tc, _ = find_discrete(t0, t1, side)
        for ti in tc:
            out.append({
                "type": "ring_plane",
                "subtype": who,
                "time_unix": _unix(ti),
                "title": title,
                "subtitle": sub,
                "focus": "saturn",
                "details": {},
            })
    return out


# ---------------------------------------------------------------------- API

class EventCatalog:
    """Calcula eventos por blocos de 10 anos e guarda em memória."""

    def __init__(self, eph: Ephemeris):
        self.eph = eph
        self._block = lru_cache(maxsize=32)(self._compute_block)
        # o pré-cálculo roda numa thread; um pedido que chega no meio espera por ele em vez de
        # calcular os mesmos blocos de novo em paralelo (~3 s cada, disputando a mesma CPU)
        self._lock = threading.Lock()

    def _compute_block(self, year: int) -> tuple[dict, ...]:
        ts = self.eph.ts
        lo = max(ts.utc(year, 1, 1).tt, ts.utc(1970, 1, 1, 0, 0, self.eph.start_unix).tt)
        hi = min(ts.utc(year + BLOCK_YEARS, 1, 1).tt, ts.utc(1970, 1, 1, 0, 0, self.eph.end_unix).tt)
        if hi <= lo:
            return ()
        t0, t1 = ts.tt_jd(lo), ts.tt_jd(hi)
        ev = []
        for f in (solar_eclipses, lunar_eclipses, transits, oppositions, great_conjunctions, saturn_ring_plane):
            ev.extend(f(self.eph, t0, t1))
        ev.sort(key=lambda e: e["time_unix"])
        return tuple(ev)

    def between(self, start_unix: float, end_unix: float) -> list[dict]:
        y0 = int(1970 + start_unix / 31_557_600) - 1
        y1 = int(1970 + end_unix / 31_557_600) + 1
        blocks = range(y0 - y0 % BLOCK_YEARS, y1 + 1, BLOCK_YEARS)
        seen, out = set(), []
        with self._lock:
            computed = [self._block(b) for b in blocks]
        for block in computed:
            for e in block:
                key = (e["type"], round(e["time_unix"]))
                if start_unix <= e["time_unix"] <= end_unix and key not in seen:
                    seen.add(key)
                    out.append(e)
        out.sort(key=lambda e: e["time_unix"])
        return out
