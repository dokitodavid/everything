"""Laboratório 01 — validação do integrador C++ (universe_core).

Três experimentos, cada um gera uma figura em lab/figures/:

1. Integrador x JPL DE440 por 100 anos (2000-2100), com e sem relatividade geral.
2. Conservação de energia: Leapfrog e Yoshida (simpléticos) x RK4 (não simplético).
3. Precessão do periélio de Mercúrio: medida x previsão da relatividade geral.

Rode a partir da raiz do projeto:
    python lab/validate_nbody.py
"""

from __future__ import annotations

import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))

import universe_core as uc  # noqa: E402
from app.bodies import BODIES  # noqa: E402
from app.ephemeris import Ephemeris  # noqa: E402

FIG = ROOT / "lab" / "figures"
FIG.mkdir(parents=True, exist_ok=True)

DAY = 86_400.0
YEAR = 365.25 * DAY
C = uc.SPEED_OF_LIGHT_KM_S
IDS = [b.id for b in BODIES]
NAMES = {b.id: b.name for b in BODIES}
GM = np.array([b.gm_km3_s2 for b in BODIES])
T0 = datetime(2000, 1, 1, 12, tzinfo=timezone.utc).timestamp()

plt.rcParams.update({
    "figure.facecolor": "#0b0f17", "axes.facecolor": "#0b0f17", "savefig.facecolor": "#0b0f17",
    "text.color": "#dfe6f2", "axes.labelcolor": "#dfe6f2", "xtick.color": "#8a97ad", "ytick.color": "#8a97ad",
    "axes.edgecolor": "#2a3346", "grid.color": "#1c2433", "axes.grid": True, "font.size": 10,
})
COLORS = {b.id: b.color for b in BODIES}


def system_at(eph: Ephemeris, t: float) -> uc.NBody:
    s = eph.states(np.array([t]))[:, 0, :]
    return uc.NBody(GM, s[:, :3], s[:, 3:])


def experiment_vs_jpl(eph: Ephemeris) -> dict:
    years = 100
    times = np.arange(0, years * YEAR + 1, 30 * DAY)
    jpl = eph.states(T0 + times)  # (corpo, tempo, 6)
    results = {}
    for label, gr in (("Newton", False), ("Newton + RG (1PN)", True)):
        sim = system_at(eph, T0)
        sim.set_relativity(gr, IDS.index("sun"))
        t = time.perf_counter()
        traj = sim.integrate(times, 0.05 * DAY, uc.Method.yoshida4)  # (tempo, corpo, 6)
        elapsed = time.perf_counter() - t
        err = np.linalg.norm(traj[:, :, :3] - np.transpose(jpl, (1, 0, 2))[:, :, :3], axis=2)
        results[label] = (err, elapsed)
        print(f"  {label:<20} {elapsed:6.2f} s de CPU para {years} anos")

    fig, axes = plt.subplots(1, 2, figsize=(13, 5), sharey=True)
    for ax, (label, (err, _)) in zip(axes, results.items()):
        for i, bid in enumerate(IDS):
            if bid == "sun":
                continue
            ax.semilogy(times / YEAR, np.maximum(err[:, i], 1e-3), color=COLORS[bid], label=NAMES[bid], lw=1.3)
        ax.set_title(f"Integrador C++ (Yoshida 4) x JPL DE440 — {label}")
        ax.set_xlabel("anos desde 2000")
    axes[0].set_ylabel("erro de posição (km)")
    axes[1].legend(loc="lower right", fontsize=8, ncol=2, frameon=False)
    fig.tight_layout()
    fig.savefig(FIG / "01_integrador_vs_jpl.png", dpi=130)
    plt.close(fig)
    return {k: v[0][-1] for k, v in results.items()}


def experiment_energy(eph: Ephemeris) -> dict:
    years, dt = 200, 1.0 * DAY
    sample = np.arange(0, years * YEAR + 1, 0.5 * YEAR)
    out = {}
    fig, ax = plt.subplots(figsize=(8, 5))
    for label, method, color in (("Leapfrog (2ª ordem, simplético)", uc.Method.leapfrog, "#8cc4ff"),
                                 ("Yoshida (4ª ordem, simplético)", uc.Method.yoshida4, "#7fd18b"),
                                 ("RK4 (4ª ordem, não simplético)", uc.Method.rk4, "#ff8a3d")):
        sim = system_at(eph, T0)
        e0 = sim.energy()
        drift = []
        for t in sample:
            sim.advance(t - sim.t, dt, method)
            drift.append(abs((sim.energy() - e0) / e0))
        drift = np.maximum(np.array(drift), 1e-17)
        out[label] = drift[-1]
        ax.semilogy(sample / YEAR, drift, color=color, label=label)
    ax.set_title(f"Conservação de energia — Sistema Solar, passo de {dt / DAY:g} dia")
    ax.set_xlabel("anos")
    ax.set_ylabel("|ΔE / E|")
    ax.legend(frameon=False)
    fig.tight_layout()
    fig.savefig(FIG / "02_conservacao_energia.png", dpi=130)
    plt.close(fig)
    return out


def experiment_mercury(eph: Ephemeris) -> dict:
    """Sol + Mercúrio isolados: a diferença RG − Newton é o efeito relativístico puro."""
    s = eph.states(np.array([T0]))[:, 0, :]
    i_sun, i_mer = IDS.index("sun"), IDS.index("mercury")
    r = np.array([[0.0, 0, 0], s[i_mer, :3] - s[i_sun, :3]])
    v = np.array([[0.0, 0, 0], s[i_mer, 3:] - s[i_sun, 3:]])
    gm = np.array([GM[i_sun], GM[i_mer]])
    mu = gm.sum()

    centuries = 1.0
    sample = np.linspace(0, centuries * 100 * YEAR, 201)
    peri = {}
    for gr in (False, True):
        sim = uc.NBody(gm, r, v)
        sim.set_relativity(gr, 0)
        lon = []
        for t in sample:
            sim.advance(t - sim.t, 0.02 * DAY, uc.Method.yoshida4)
            p, q = sim.positions(), sim.velocities()
            el = uc.state_to_elements(p[1] - p[0], q[1] - q[0], mu)
            lon.append(el["raan"] + el["argp"])  # longitude do periélio
        peri[gr] = np.unwrap(np.array(lon))

    diff_arcsec = np.degrees(peri[True] - peri[False]) * 3600
    el0 = uc.state_to_elements(r[1], v[1], mu)
    a, e = el0["a"], el0["e"]
    per_orbit = 6 * np.pi * GM[i_sun] / (C**2 * a * (1 - e**2))
    orbits = centuries * 100 * YEAR / (2 * np.pi * np.sqrt(a**3 / mu))
    theory = np.degrees(per_orbit * orbits) * 3600
    measured = diff_arcsec[-1]

    fig, ax = plt.subplots(figsize=(8, 5))
    ax.plot(sample / YEAR, diff_arcsec, color="#c9a2ff", lw=2, label="medido (integrador C++)")
    ax.plot(sample / YEAR, theory * sample / sample[-1], "--", color="#dfe6f2", lw=1,
            label="teoria: 6πGM / c²a(1−e²) por órbita")
    ax.set_title(f"Precessão relativística do periélio de Mercúrio: {measured:.2f}″ por século")
    ax.set_xlabel("anos")
    ax.set_ylabel("avanço do periélio (segundos de arco)")
    ax.legend(frameon=False)
    fig.tight_layout()
    fig.savefig(FIG / "03_precessao_mercurio.png", dpi=130)
    plt.close(fig)
    return {"medido": measured, "teoria": theory}


def main() -> None:
    eph = Ephemeris()
    print("1) Integrador x JPL DE440 (100 anos)")
    final = experiment_vs_jpl(eph)
    for label, err in final.items():
        print(f"   erro final em 2100 — {label}:")
        for i, bid in enumerate(IDS):
            if bid != "sun":
                print(f"      {NAMES[bid]:<9} {err[i]:>14,.0f} km")
    print("2) Conservação de energia (200 anos, passo 1 dia)")
    for label, d in experiment_energy(eph).items():
        print(f"   {label:<34} |ΔE/E| = {d:.2e}")
    print("3) Periélio de Mercúrio")
    m = experiment_mercury(eph)
    print(f"   medido {m['medido']:.3f}″/século   teoria {m['teoria']:.3f}″/século")
    print(f"Figuras em {FIG}")


if __name__ == "__main__":
    main()
