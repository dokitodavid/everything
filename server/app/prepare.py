"""Baixa e prepara os dados locais (rode uma vez):

    python -m app.prepare

- de440s.bsp             efeméride planetária do JPL (~32 MB)
- hipparcos_main.tsv     catálogo Hipparcos completo, via VizieR (~9 MB)
- bright_stars.json      céu de fundo gerado a partir do Hipparcos
- sbdb_*.json            asteroides do JPL SBDB (H < 15 + NEOs)
- asteroids_elements.bin elementos orbitais compactos para o navegador
"""

from . import asteroids
from .ephemeris import DATA_DIR, Ephemeris
from .stars import build_bright_stars


def main() -> None:
    print(f"Pasta de dados: {DATA_DIR}")
    print("Efeméride JPL DE440s...")
    eph = Ephemeris()
    print(f"  cobertura (unix): {eph.start_unix:.0f} .. {eph.end_unix:.0f}")
    print("Catálogo Hipparcos...")
    cat = build_bright_stars()
    print(f"  {cat['count']} estrelas até magnitude {cat['mag_limit']}")
    print("Asteroides (JPL SBDB)...")
    meta = asteroids.build()
    print(f"  {meta['count']} asteroides, época JD {meta['epoch_jd_tdb']}")
    for code, n in meta["class_counts"].items():
        if n:
            print(f"    {code}: {n}")
    print(f"  rotulados (planetas anões e maiores): {', '.join(x['name'] for x in meta['named'])}")
    print("Pronto.")


if __name__ == "__main__":
    main()
