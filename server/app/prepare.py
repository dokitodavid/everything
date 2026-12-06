"""Baixa e prepara os dados locais (rode uma vez):

    python -m app.prepare

- de440s.bsp             efeméride planetária do JPL (~32 MB)
- hipparcos_main.tsv     catálogo Hipparcos completo, via VizieR (~9 MB)
- bright_stars.json      céu de fundo (JSON, mag <= 6,5)
- star_field.bin         céu compacto (binário, mag <= 7,5, movimento próprio até 2026)
- sbdb_*.json            asteroides do JPL SBDB (H < 15 + NEOs)
- asteroids_elements.bin elementos orbitais compactos para o navegador
- textures/              mapas reais dos planetas e a Via Láctea do Gaia (~48 MB baixados uma vez)
"""

from . import asteroids, textures
from .ephemeris import DATA_DIR, Ephemeris
from .stars import build_bright_stars, build_star_field


def main() -> None:
    print(f"Pasta de dados: {DATA_DIR}")
    print("Efeméride JPL DE440s...")
    eph = Ephemeris()
    print(f"  cobertura (unix): {eph.start_unix:.0f} .. {eph.end_unix:.0f}")
    print("Catálogo Hipparcos...")
    cat = build_bright_stars()
    print(f"  {cat['count']} estrelas até magnitude {cat['mag_limit']}")
    _, _, n = build_star_field()
    print(f"  céu compacto: {n} estrelas")
    print("Asteroides (JPL SBDB)...")
    meta = asteroids.build()
    print(f"  {meta['count']} asteroides, época JD {meta['epoch_jd_tdb']}")
    for code, n in meta["class_counts"].items():
        if n:
            print(f"    {code}: {n}")
    print(f"  rotulados (planetas anões e maiores): {', '.join(x['name'] for x in meta['named'])}")
    print("Texturas (Solar System Scope, NASA New Horizons, ESA Gaia)...")
    man = textures.build()
    total = sum(man.get("sizes", {}).values())
    print(f"  {len(man.get('sizes', {}))} mapas WebP, {total / 1e6:.1f} MB para o navegador")
    print(f"  Via Láctea: projeção detectada {man['sky']['projection_detected']} {man['sky']['projection_scores']}")
    ring = man["rings"]["saturn"]
    print(f"  anéis de Saturno: {ring['inner_km']:.0f}–{ring['outer_km']:.0f} km "
          f"(fim da divisão de Cassini previsto {ring['check']['cassini_end_km']:.0f} km; real 122 170 km)")
    print("Pronto.")


if __name__ == "__main__":
    main()
