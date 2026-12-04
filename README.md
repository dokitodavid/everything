# Universe

Um explorador do universo **real**: posições de verdade, dados de verdade, física de verdade.
Começa pelo Sistema Solar e vai se expandindo até a teia cósmica.

> **Fase 2 (atual):** núcleo de física em **C++**, usado pelo Python (pybind11) e pelo navegador
> (WebAssembly). Integrador de N corpos simplético com relatividade geral, validado contra o JPL,
> e os **128 mil asteroides** do JPL SBDB orbitando ao vivo.
>
> Fase 1: Sistema Solar em tempo real com efemérides do JPL, céu real (Hipparcos) e tempo de 1849 a 2150.

## O que dá para fazer

- Ver o Sol, os 8 planetas, a Lua e Plutão **nas posições reais de agora** (ou de qualquer data entre 1849 e 2150).
- Acelerar, pausar ou voltar no tempo (de tempo real até 1 ano por segundo).
- Clicar num corpo para voar até ele e ver os dados físicos e a **órbita osculadora**
  (semieixo maior, excentricidade, inclinação, período, periélio/afélio, obliquidade), calculada a partir do estado atual.
- Céu de fundo com as ~8.900 estrelas visíveis a olho nu, com cores derivadas do índice B−V.
- **128.271 asteroides** (todos com H < 15, mais todos os NEOs conhecidos), propagados em C++/WASM a cada quadro,
  por grupo: próximos da Terra, cinturão principal, troianos de Júpiter, objetos externos (centauros e transnetunianos).
- **Fantasmas do integrador**: o navegador integra o Sistema Solar por conta própria (C++ em WebAssembly, Yoshida 4ª ordem)
  e mostra, ao lado de cada corpo, onde *a física integrada* diz que ele está. O painel mostra o erro em km contra o JPL
  e a deriva de energia. Dá para ligar e desligar a **relatividade geral** e ver o fantasma de Mercúrio se afastar.

## Arquitetura

```
universe/
├── core/            C++17: a física pesada, um código só para Python e navegador
│   ├── include/universe/  vec3, kepler, nbody
│   ├── src/               Kepler (lote com chute quente), N corpos (leapfrog, Yoshida 4, RK4, 1PN)
│   ├── python/module.cpp  módulo pybind11 `universe_core` (NumPy)
│   ├── wasm/bindings.cpp  módulo embind para o navegador
│   └── build-wasm.ps1     compila para web/src/wasm/
├── server/          Python: dados e física "de referência"
│   ├── app/
│   │   ├── main.py        API FastAPI
│   │   ├── ephemeris.py   efemérides JPL DE440s (Skyfield) → eclíptico J2000
│   │   ├── bodies.py      catálogo físico (GM, raios, polos IAU)
│   │   ├── stars.py       catálogo Hipparcos (VizieR)
│   │   ├── asteroids.py   elementos orbitais do JPL SBDB
│   │   └── prepare.py     baixa/prepara os dados
│   ├── tests/             testes de física (efemérides e núcleo C++)
│   └── environment.yml    ambiente conda
├── lab/             experimentos e figuras (Python + núcleo C++)
└── web/             TypeScript + Three.js: o universo na tela
    └── src/
        ├── wasm/          núcleo C++ compilado (gerado, versionado)
        ├── physics/       Hermite, Kepler, vetores
        ├── sim/           relógio, cache de efemérides, simulação "fantasma"
        ├── render/        corpos, céu, asteroides, texturas, coordenadas
        └── ui/            estatísticas do painel
```

### Como os dados fluem

1. O servidor lê o kernel **JPL DE440s** e devolve estados (posição em km, velocidade em km/s)
   numa grade de tempos, em binário `float64`, no referencial **eclíptico J2000 baricêntrico**.
2. O navegador guarda janelas dessa grade e **interpola com Hermite cúbico** (usa posição e velocidade,
   erro ∝ h⁴). O tamanho da janela se adapta à velocidade do tempo.
3. As órbitas desenhadas são **elipses de Kepler osculadoras**, recalculadas a partir do estado (r, v) e de μ = G(M+m).
4. A cena usa uma **origem flutuante** (o corpo em foco fica em (0,0,0)) e um depth buffer logarítmico,
   para conviver com escalas de 1 km a bilhões de km.
5. Os asteroides chegam uma vez como elementos orbitais (`float32`, numa época comum, ~3 MB). O C++ pré-calcula
   a orientação de cada órbita e, a cada quadro, só resolve a equação de Kepler partindo da solução anterior.

### O núcleo C++

| Peça | O que faz |
|---|---|
| `NBody` | gravitação de N corpos (soma direta), integradores **leapfrog** (2ª ordem), **Yoshida** (4ª ordem, simplético) e **RK4** |
| Relatividade | correção **1PN de Schwarzschild** em torno do Sol; como a força depende da velocidade, o "kick" usa ponto médio implícito para manter a simetria temporal |
| `OrbitBatch` | Kepler em lote: base perifocal pré-calculada, Newton com chute quente e seno/cosseno "girados" por Taylor |
| `solve_kepler`, `elements_to_state`, `state_to_elements` | conversões de dois corpos usadas nos testes e no laboratório |

## Rodando (Windows / PowerShell)

Pré-requisitos: Anaconda/Miniconda, Node.js 20+ e, para recompilar o núcleo para Python,
o Visual Studio 2022 Build Tools (C++).

### 1. Ambiente e dados

```powershell
conda env create -f server/environment.yml
```

Se o ambiente já existe da fase 1, atualize:

```powershell
conda env update -f server/environment.yml
```

```powershell
conda activate universe
```

```powershell
cd server; python -m app.prepare; cd ..
```

`prepare` baixa uma única vez ~70 MB para `server/data/` (efeméride do JPL, Hipparcos via VizieR e os
elementos de 128 mil asteroides do JPL SBDB).

### 2. Núcleo C++ para Python

```powershell
$env:CMAKE_GENERATOR = "Visual Studio 17 2022"; pip install ./core --no-build-isolation
```

### 3. Servidor

```powershell
cd server; uvicorn app.main:app --port 8000
```

Se o comando `conda` não for reconhecido no PowerShell, rode `C:\Users\<você>\anaconda3\Scripts\conda.exe init powershell` uma vez e reabra o terminal.

### 4. Front-end (em outro terminal)

```powershell
cd web; npm install; npm run dev
```

Abra http://localhost:5173. O núcleo WebAssembly já vem compilado em `web/src/wasm/`.

### Recompilar o núcleo para WebAssembly (só se mexer no C++)

Com o ambiente `universe` ativo (o Emscripten vem do conda-forge):

```powershell
.\core\build-wasm.ps1
```

### Testes

```powershell
cd server; python -m pytest -q
```

Efemérides: distância e velocidade da Terra no periélio, perigeu e apogeu da Lua, latitude eclíptica dos planetas,
datas históricas (1850, Apollo 11) e futuras (2149).
Núcleo C++: resíduo da equação de Kepler, ida e volta elementos ↔ estado, lote quente == solução fria,
energia que não deriva (Yoshida) contra a que deriva (RK4), **precessão de Mercúrio**, convergência da relatividade
com o passo e o Sistema Solar inteiro contra o JPL por 10 anos.

### Laboratório

```powershell
python lab/validate_nbody.py
```

Integra o Sistema Solar por 100 anos e grava as figuras em `lab/figures/`:

| Experimento | Resultado |
|---|---|
| Erro contra o JPL em 2100 (Yoshida, passo de 0,05 dia, **com** relatividade) | Mercúrio 65 km, Terra 62 km, Júpiter 75 km, Netuno 919 km, Lua 1.774 km |
| O mesmo **sem** relatividade | Mercúrio 3.768 km, Vênus 9.138 km, Terra 6.092 km |
| Deriva de energia em 200 anos (passo de 1 dia) | leapfrog 1,9·10⁻⁶ · **Yoshida 1,3·10⁻⁸** · RK4 5,1·10⁻⁶ (e crescendo) |
| Precessão do periélio de Mercúrio por relatividade | **43,02″ por século** (Einstein: 42,98″) |

O erro residual vem do que o modelo não tem: os asteroides grandes, o achatamento da Terra (a Lua sente isso),
marés e as luas dos planetas externos (que o JPL modela, e aqui estão somadas no baricentro).

### Desempenho

Kepler para os 128.271 asteroides, num quadro, em C++ nativo: ~5 ms em tempo real e ~9 ms a 1 ano/s
(frio, sem chute anterior: ~45 ms). No navegador (WASM, medido no Chromium): ~6,5 ms em tempo real e ~11 ms a 1 ano/s. Como isso pesa,
os asteroides passam a ser atualizados a ~30–40 Hz em vez de a cada quadro, sem afetar o resto da cena.

## Controles

| Ação | Como |
|---|---|
| Focar um corpo | clique na lista, no rótulo ou na esfera |
| Girar / zoom | arrastar / roda do mouse |
| Pausar | `espaço` |
| Mais rápido / mais devagar (e tempo reverso) | `+` / `-` ou os botões « » |
| Voltar para agora | `N` |
| Ir para uma data | campo de data na barra de tempo |
| Grupos de asteroides, fantasmas, relatividade | caixas na barra lateral |

## Fontes de dados

| Dado | Fonte |
|---|---|
| Posições e velocidades | JPL Planetary Ephemeris **DE440s** (Park et al. 2021), via [Skyfield](https://rhodesmill.org/skyfield/) |
| Raios, polos e rotação | IAU WGCCRE 2015 (Archinal et al. 2018) |
| Parâmetros gravitacionais (GM) | JPL Solar System Dynamics |
| Estrelas | **Hipparcos** Main Catalogue (ESA 1997), CDS/VizieR I/239 |
| Asteroides | **JPL Small-Body Database** (SBDB Query API) |

## Limitações conhecidas

- Texturas dos planetas são **procedurais e provisórias**: elas não mostram a geografia real.
- Marte e os planetas externos usam a posição do **baricentro do sistema** (luas incluídas). A diferença
  para o centro do planeta vai de menos de 1 m (Marte) a alguns milhares de km (Plutão–Caronte).
- Orientação dos polos usa só os termos constantes da IAU. Para a Lua isso dá um erro de ~1,5° no eixo.
- Estrelas do fundo ficam na posição de 1991,25 (movimento próprio ainda não aplicado).
- Asteroides seguem **Kepler puro** (Sol + elementos osculadores de uma época). Longe da época, Júpiter
  desvia as órbitas: o erro cresce para milhares de km em anos e para muito mais em séculos.
  Os NEOs, que passam perto da Terra, são os mais afetados.
- O Emscripten do conda-forge para Windows vem com um binaryen antigo, então o `.wasm` é ligado com `-O1`
  (sem `wasm-opt`). O código C++ em si é compilado com `-O3`.

## Próximas fases

1. ~~Sistema Solar ao vivo~~ ✔
2. ~~**Núcleo C++**: integrador N-corpos simplético com pybind11 e WebAssembly, validado contra o JPL; asteroides (JPL SBDB)~~ ✔
3. **Vizinhança estelar** em 3D (Hipparcos → Gaia DR3) com octree e transição de escala.
4. Exoplanetas (NASA Exoplanet Archive) e modelo da Via Láctea.
5. Universo profundo (SDSS / DESI) e laboratório de estatística.
