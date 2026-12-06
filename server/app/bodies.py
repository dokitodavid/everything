"""Catálogo físico dos corpos do Sistema Solar.

Fontes:
- GM: JPL DE440 / constantes do SSD (km^3/s^2).
- Raios médios e orientação (polo e meridiano principal): IAU WGCCRE 2015
  (Archinal et al. 2018). Os termos periódicos pequenos foram omitidos.

O polo é dado em ICRF (RA/Dec, J2000). W(d) = W0 + Wdot * d, com d em dias desde J2000.
"""

from dataclasses import dataclass, asdict

G_KM = 6.67430e-20  # constante gravitacional em km^3 / (kg s^2)


@dataclass(frozen=True)
class Body:
    id: str
    name: str
    kind: str  # star | planet | dwarf | moon
    naif: int  # código NAIF usado no kernel SPICE
    parent: str | None
    radius_km: float
    gm_km3_s2: float
    pole_ra_deg: float
    pole_dec_deg: float
    w0_deg: float
    wdot_deg_per_day: float
    color: str  # cor base para a renderização procedural
    note: str = ""

    @property
    def mass_kg(self) -> float:
        return self.gm_km3_s2 / G_KM

    @property
    def rotation_period_h(self) -> float:
        return 360.0 / self.wdot_deg_per_day * 24.0

    @property
    def radii_km(self) -> tuple[float, float]:
        """(equatorial, polar), IAU WGCCRE 2015. Os gigantes gasosos são bem achatados."""
        return RADII_KM.get(self.id, (self.radius_km, self.radius_km))

    def to_dict(self) -> dict:
        d = asdict(self)
        d["mass_kg"] = self.mass_kg
        d["rotation_period_h"] = self.rotation_period_h
        d["equatorial_radius_km"], d["polar_radius_km"] = self.radii_km
        return d


# Raios equatorial e polar (km), IAU WGCCRE 2015 (Archinal et al. 2018).
RADII_KM = {
    "mercury": (2_440.53, 2_438.26),
    "earth": (6_378.1366, 6_356.7519),
    "mars": (3_396.19, 3_376.20),
    "jupiter": (71_492.0, 66_854.0),
    "saturn": (60_268.0, 54_364.0),
    "uranus": (25_559.0, 24_973.0),
    "neptune": (24_764.0, 24_341.0),
}


BODIES: list[Body] = [
    Body("sun", "Sol", "star", 10, None, 695_700.0, 1.32712440041279419e11,
         286.13, 63.87, 84.176, 14.1844, "#ffd27a"),
    Body("mercury", "Mercúrio", "planet", 199, "sun", 2_439.4, 22_031.868551,
         281.0103, 61.4155, 329.5988, 6.1385108, "#9a948c"),
    Body("venus", "Vênus", "planet", 299, "sun", 6_051.8, 324_858.592000,
         272.76, 67.16, 160.20, -1.4813688, "#e3c58f"),
    Body("earth", "Terra", "planet", 399, "sun", 6_371.0084, 398_600.435507,
         0.0, 90.0, 190.147, 360.9856235, "#3d7cc9"),
    Body("moon", "Lua", "moon", 301, "earth", 1_737.4, 4_902.800118,
         269.9949, 66.5392, 38.3213, 13.17635815, "#b9b5ad",
         "Polo aproximado: sem os termos periódicos IAU (ciclo de 18,6 anos); "
         "a inclinação do eixo sai ~5° em vez de ~6,7°."),
    Body("mars", "Marte", "planet", 4, "sun", 3_389.5, 42_828.375816,
         317.269, 54.432, 176.049863, 350.891982443, "#c1583a",
         "Posição do baricentro do sistema marciano (diferença < 1 m)."),
    Body("jupiter", "Júpiter", "planet", 5, "sun", 69_911.0, 126_712_764.1,
         268.057, 64.495, 284.95, 870.5360000, "#d2b48c",
         "Posição do baricentro do sistema joviano (luas incluídas)."),
    Body("saturn", "Saturno", "planet", 6, "sun", 58_232.0, 37_940_584.84,
         40.589, 83.537, 38.90, 810.7939024, "#e4cf95",
         "Posição do baricentro do sistema de Saturno (luas incluídas)."),
    Body("uranus", "Urano", "planet", 7, "sun", 25_362.0, 5_794_556.4,
         257.311, -15.175, 203.81, -501.1600928, "#9fd6dc",
         "Posição do baricentro do sistema de Urano."),
    Body("neptune", "Netuno", "planet", 8, "sun", 24_622.0, 6_836_527.1,
         299.36, 43.46, 249.978, 541.1397757, "#4b70dd",
         "Posição do baricentro do sistema de Netuno."),
    Body("pluto", "Plutão", "dwarf", 9, "sun", 1_188.3, 975.5,
         132.993, -6.163, 302.695, 56.3625225, "#c9b49a",
         "Posição do baricentro Plutão–Caronte; GM do sistema."),
]

BODY_BY_ID = {b.id: b for b in BODIES}
