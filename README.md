# Universe

Um explorador do universo **real**: posições de verdade, dados de verdade, física de verdade.
Começa pelo Sistema Solar e vai se expandindo até a teia cósmica.

> **Fase 1 (atual):** Sistema Solar em tempo real, com efemérides do JPL, céu de fundo real
> (Hipparcos), controle de tempo de 1849 a 2150 e estatísticas orbitais calculadas ao vivo.

## O que dá para fazer

- Ver o Sol, os 8 planetas, a Lua e Plutão **nas posições reais de agora** (ou de qualquer data entre 1849 e 2150).
- Acelerar, pausar ou voltar no tempo (de tempo real até 1 ano por segundo).
- Clicar num corpo para voar até ele e ver os dados físicos e a **órbita osculadora**
  (semieixo maior, excentricidade, inclinação, período, periélio/afélio, obliquidade), calculada a partir do estado atual.
- Céu de fundo com as ~8.900 estrelas visíveis a olho nu, com cores derivadas do índice B−V.

## Arquitetura

```
universe/
├── server/          Python: dados e física "de referência"
│   ├── app/
│   │   ├── main.py        API FastAPI
│   │   ├── ephemeris.py   efemérides JPL DE440s (Skyfield) → eclíptico J2000
│   │   ├── bodies.py      catálogo físico (GM, raios, polos IAU)
│   │   ├── stars.py       catálogo Hipparcos (VizieR)
│   │   └── prepare.py     baixa/prepara os dados
│   ├── tests/             testes de sanidade física
│   └── environment.yml    ambiente conda
├── web/             TypeScript + Three.js: o universo na tela
│   └── src/
│       ├── physics/       Hermite, Kepler, vetores (futuro núcleo C++/WASM)
│       ├── sim/           relógio e cache de efemérides
│       ├── render/        corpos, céu, texturas, coordenadas
│       └── ui/            estatísticas do painel
└── core/            (fase 2) C++: integrador N-corpos → pybind11 + WebAssembly
```

### Como os dados fluem

1. O servidor lê o kernel **JPL DE440s** e devolve estados (posição em km, velocidade em km/s)
   numa grade de tempos, em binário `float64`, no referencial **eclíptico J2000 baricêntrico**.
2. O navegador guarda janelas dessa grade e **interpola com Hermite cúbico** (usa posição e velocidade,
   erro ∝ h⁴). O tamanho da janela se adapta à velocidade do tempo.
3. As órbitas desenhadas são **elipses de Kepler osculadoras**, recalculadas a partir do estado (r, v) e de μ = G(M+m).
4. A cena usa uma **origem flutuante** (o corpo em foco fica em (0,0,0)) e um depth buffer logarítmico,
   para conviver com escalas de 1 km a bilhões de km.

## Rodando (Windows / PowerShell)

Pré-requisitos: Anaconda/Miniconda e Node.js 20+.

### 1. Servidor Python

```powershell
conda env create -f server/environment.yml
```

```powershell
conda activate universe
```

```powershell
cd server; python -m app.prepare
```

`prepare` baixa uma única vez ~40 MB para `server/data/` (efeméride do JPL + Hipparcos via VizieR).

```powershell
uvicorn app.main:app --port 8000
```

Se o comando `conda` não for reconhecido no PowerShell, rode `C:\Users\<você>\anaconda3\Scripts\conda.exe init powershell` uma vez e reabra o terminal.

### 2. Front-end (em outro terminal)

```powershell
cd web; npm install; npm run dev
```

Abra http://localhost:5173.

### Testes

```powershell
cd server; python -m pytest -q
```

Verificam valores físicos conhecidos: distância e velocidade da Terra no periélio, perigeu e apogeu da Lua,
latitude eclíptica dos planetas, datas históricas (1850, Apollo 11) e futuras (2149).

## Controles

| Ação | Como |
|---|---|
| Focar um corpo | clique na lista, no rótulo ou na esfera |
| Girar / zoom | arrastar / roda do mouse |
| Pausar | `espaço` |
| Mais rápido / mais devagar (e tempo reverso) | `+` / `-` ou os botões « » |
| Voltar para agora | `N` |
| Ir para uma data | campo de data na barra de tempo |

## Fontes de dados

| Dado | Fonte |
|---|---|
| Posições e velocidades | JPL Planetary Ephemeris **DE440s** (Park et al. 2021), via [Skyfield](https://rhodesmill.org/skyfield/) |
| Raios, polos e rotação | IAU WGCCRE 2015 (Archinal et al. 2018) |
| Parâmetros gravitacionais (GM) | JPL Solar System Dynamics |
| Estrelas | **Hipparcos** Main Catalogue (ESA 1997), CDS/VizieR I/239 |

## Limitações conhecidas (fase 1)

- Texturas dos planetas são **procedurais e provisórias**: elas não mostram a geografia real.
- Marte e os planetas externos usam a posição do **baricentro do sistema** (luas incluídas). A diferença
  para o centro do planeta vai de menos de 1 m (Marte) a alguns milhares de km (Plutão–Caronte).
- Orientação dos polos usa só os termos constantes da IAU. Para a Lua isso dá um erro de ~1,5° no eixo.
- Estrelas do fundo ficam na posição de 1991,25 (movimento próprio ainda não aplicado).

## Próximas fases

1. ~~Sistema Solar ao vivo~~ ✔
2. **Núcleo C++**: integrador N-corpos simplético com pybind11 e WebAssembly, validado contra o JPL; asteroides (JPL SBDB).
3. **Vizinhança estelar** em 3D (Hipparcos → Gaia DR3) com octree e transição de escala.
4. Exoplanetas (NASA Exoplanet Archive) e modelo da Via Láctea.
5. Universo profundo (SDSS / DESI) e laboratório de estatística.
