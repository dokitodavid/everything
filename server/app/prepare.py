"""Baixa e prepara os dados locais (rode uma vez):

    python -m app.prepare

- de440s.bsp      efeméride planetária do JPL (~32 MB)
- hipparcos_main.tsv  catálogo Hipparcos completo, via VizieR (~10 MB)
- bright_stars.json  céu de fundo gerado a partir do Hipparcos
"""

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
    print("Pronto.")


if __name__ == "__main__":
    main()
