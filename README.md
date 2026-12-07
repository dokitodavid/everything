# Universe

Um explorador do universo **real**: posições de verdade, dados de verdade, física de verdade.
Começa pelo Sistema Solar e vai se expandindo até a teia cósmica.

> **Fase 3 (atual): cinema.** Mapas reais dos planetas, luz fisicamente medida (irradiância, exposição
> automática, tone mapping de filme), atmosferas com espalhamento, anéis com sombras, eclipses de verdade,
> ofuscamento da lente, a Via Láctea do Gaia — e uma câmera de cinema: voos, tour guiado, modo cinema
> e **eventos reais** (eclipses, trânsitos, oposições) para assistir. Tudo mais leve: Kepler dos asteroides
> na GPU, texturas sob demanda, resolução adaptativa e um "modo leve" automático para máquinas sem GPU.
>
> Fase 2: núcleo de física em **C++** (pybind11 + WebAssembly), integrador de N corpos com relatividade
> geral validado contra o JPL, 128 mil asteroides do JPL SBDB.
> Fase 1: Sistema Solar em tempo real com efemérides do JPL, céu real (Hipparcos) e tempo de 1849 a 2150.

## O que dá para fazer

### Cinema (fase 3)

- **Intro, tour e modo cinema** (`C`, `T`): barras de cinema, legendas, voos de câmera suaves
  (zoom-e-panorâmica ótimo de van Wijk & Nuij), enquadramento "de capa" com o Sol de lado; a interface some.
- **Eventos reais** (`E`): eclipses solares e lunares, trânsitos de Mercúrio e Vênus, oposições, grandes
  conjunções e os cruzamentos do plano dos anéis de Saturno, calculados da efeméride do JPL de 1849 a 2150.
  Um clique viaja até o instante e monta a cena: o eclipse solar visto do Sol e depois **do chão**, no ponto
  de máximo, com o Sol sumindo atrás da Lua; o eclipse lunar com a Terra tapando o Sol, visto da Lua.
- **Luz física**: a irradiância cai com 1/r² (1 UA = 1), a câmera mede a cena e se adapta como um olho
  (Plutão fica escuro, a Terra perto do Sol estoura) e o AgX faz o papel do filme. Regolito
  (Lommel–Seeliger) para a Lua e Mercúrio, Minnaert para os gigantes gasosos.
- **Terra**: mapa real de dia, nuvens com sombra, oceano com reflexo do Sol, luzes das cidades no lado noturno,
  atmosfera com espalhamento Rayleigh + Mie (céu azul no limbo, crepúsculo laranja no terminador).
- **Anéis** de Saturno com o perfil radial real (calibrado na divisão de Cassini), sombra dos anéis no planeta
  e do planeta nos anéis; anéis estreitos de Urano.
- **Eclipses de verdade** no shader: a sombra da Lua na Terra e a da Terra na Lua vêm da sobreposição dos discos.
- **Sol** com escurecimento de limbo, granulação e coroa; **ofuscamento da lente** (halo, estrela de difração,
  fantasmas) proporcional ao brilho real do Sol na posição da câmera.
- **Céu**: a Via Láctea do Gaia EDR3 (1,8 bilhão de estrelas) reprojetada para o eclíptico, mais as
  ~25 mil estrelas do Hipparcos até magnitude 7,5 com movimento próprio e cor de corpo negro.
- **Nada serrilhado**: planetas e Sol são esferas exatas, calculadas pixel a pixel (raio–esfera no shader, não
  um poliedro), com antisserrilhamento analítico na borda; órbitas são fitas na tela com borda suave; a Terra tem
  mapas de 8k (dia e luzes das cidades) e há granulação de filme com vinheta.
- **Relevo de verdade**: crateras, mares e vulcões aparecem no terminador a partir da altimetria a laser —
  **LOLA** (Lunar Reconnaissance Orbiter) para a Lua e **MOLA** (Mars Global Surveyor) para Marte — convertida
  em mapas de declividade que inclinam a luz em cada pixel.

### Base (fases 1 e 2)

- Ver o Sol, os 8 planetas, a Lua e Plutão **nas posições reais de agora** (ou de qualquer data entre 1849 e 2150).
- Acelerar, pausar ou voltar no tempo (de tempo real até 1 ano por segundo).
- Clicar num corpo para voar até ele e ver os dados físicos e a **órbita osculadora**
  (semieixo maior, excentricidade, inclinação, período, periélio/afélio, obliquidade), calculada a partir do estado atual.
- **128.271 asteroides** (todos com H < 15, mais todos os NEOs conhecidos), com a equação de Kepler resolvida
  na GPU a cada quadro, por grupo: próximos da Terra, cinturão principal, troianos de Júpiter, objetos externos
  (centauros e transnetunianos).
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
│   │   ├── events.py      eclipses, trânsitos, oposições, conjunções, plano dos anéis
│   │   ├── textures.py    mapas reais → WebP prontos para a GPU; Via Láctea do Gaia reprojetada
│   │   └── prepare.py     baixa/prepara os dados
│   ├── tests/             testes de física (efemérides, núcleo C++, eventos, orientação)
│   └── environment.yml    ambiente conda
├── lab/             experimentos e figuras (Python + núcleo C++)
└── web/             TypeScript + Three.js: o universo na tela
    └── src/
        ├── wasm/          núcleo C++ compilado (gerado, versionado; carregado só quando os fantasmas ligam)
        ├── physics/       Hermite, Kepler, vetores
        ├── camera/        rig de câmera: voos, tomadas, telescópio, câmera no chão de um corpo
        ├── sim/           relógio (com aceleração suave), cache de efemérides, simulação "fantasma"
        ├── render/        materiais físicos, atmosfera, anéis, Sol e coroa, céu, ofuscamento,
        │                  exposição, asteroides na GPU, texturas sob demanda, resolução adaptativa
        └── ui/            cinema (legendas, barras), diretor de cenas, tour, painel de eventos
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

`prepare` baixa uma única vez para `server/data/` a efeméride do JPL, o Hipparcos (VizieR), os elementos de
128 mil asteroides (JPL SBDB) e ~166 MB de fontes de imagem (mapas de até 8k dos planetas, da Lua, das nuvens e
dos anéis, Plutão, o céu do Gaia e a altimetria da Lua e de Marte), que viram ~20 MB de WebP em
`server/data/textures/` com um `manifest.json` (créditos, calibração dos anéis, projeção do céu, escala do relevo).
A pasta `server/data/` fica fora do git. Sem as texturas, o app usa mapas procedurais.
Se o Wikimedia limitar os downloads (HTTP 429, "espere 10 min"), o `prepare` pega a miniatura oficial de 3840 px
do mesmo mapa e avisa; rodar de novo mais tarde troca pelo original.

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
Eventos, contra o catálogo da NASA (Espenak): eclipses solares de 2023 a 2031 (total, anular, híbrido, parcial —
horário em ±3 min, gama em ±0,005, ponto de máximo em ±1°), eclipses lunares (magnitude umbral), trânsitos de
Vênus (2012) e Mercúrio (2019, 2032), a grande conjunção de 2020, oposições e o cruzamento do plano dos anéis de
Saturno em 2025. Orientação: o meridiano de Greenwich bate com o tempo sideral.
Texturas: a declividade do relevo contra a derivada analítica (inclusive na emenda de ±180°), paredes de cratera
inclinadas para dentro, máscara do oceano, o plano B de download (miniatura) e o manifesto gerado — arquivos
presentes, créditos completos e a calibração dos anéis de Saturno conferida pela divisão de Cassini.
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

- **Asteroides na GPU**: cada vértice carrega a sua órbita e o shader resolve Kepler (chute de Danby + Newton)
  para os 128 mil a cada quadro. A CPU só envia um número por quadro (o tempo); a anomalia de referência é
  refeita em float64 de tempos em tempos, para o float32 da GPU não perder precisão. Antes: ~6,5 ms de WASM por quadro.
- **Texturas sob demanda**: cada mapa só é baixado quando o corpo passa de ~14 px na tela, entra com fade
  e é liberado da GPU 30 s depois de sair de cena. A Terra chega em 4k (~3 MB com nuvens e luzes) e só troca
  para o 8k quando o raio do disco passa de ~650 px no buffer: abaixo disso o 4k (~650 texels por radiano) já
  tem um texel por pixel. Se um download falha, a nova tentativa espera 10 s (30 s para o 8k), em vez de repetir
  a cada quadro. O núcleo WASM só carrega quando os fantasmas são ligados.
- **Resolução adaptativa** (quadros acima de ~24 ms baixam a densidade de pixels; folga sobe de volta) e
  **quadros ociosos**: com o tempo pausado e a câmera parada, redesenha a cada 250 ms.
- **Modo leve automático**: sem GPU de verdade (WARP, SwiftShader, llvmpipe — máquinas virtuais, área de trabalho
  remota, driver genérico), o WebGL roda na CPU e cada coisa custa diferente: o ANGLE emula cada ponto com
  tamanho (~0,15 µs, e sem tamanho o ponto nem aparece no Direct3D), linhas instanciadas custam ~0,4 ms cada,
  e cada `pow`/`exp` de tela cheia custa ~1 ms. O app então desliga o MSAA e o filtro anisotrópico, usa 6 amostras
  na atmosfera (em vez de 10) e desenha 1 em cada 4 asteroides (mais todos os que têm nome) como segmentos de
  1 px: o mesmo pixel por ~1/3 do custo de um ponto. Force com `?lite=1` ou `?lite=0` na URL.
- **Shaders sem contas caras**: o brilho do Sol na lente sai de polinômios (Chebyshev para a estrela de difração,
  quadrados sucessivos para os raios, uma fração no lugar da exponencial); a sombra de eclipse só roda nos corpos
  que podem estar num cone de sombra (teste na CPU); a atmosfera tira a densidade de Mie da de Rayleigh quando as
  escalas de altura são múltiplas (na Terra, a 4ª potência); a Terra só lê nuvens, luzes e reflexo onde eles
  aparecem. A Via Láctea é uma esfera com o mapa gravado já na curva do sRGB (valor^(1/2,4), com o ponto de
  preto e o contraste aplicados no servidor): no pixel, uma leitura e uma multiplicação.
- **Pacote**: o three.js vai num arquivo à parte (570 kB, 140 kB gzip). Ele só muda com a versão da biblioteca,
  então fica no cache, e cada atualização do app baixa ~105 kB (39 kB gzip).
- **Servidor**: os dados carregados sob demanda (estrelas, asteroides, blocos de eventos) têm trava, então
  pedidos simultâneos não refazem o mesmo trabalho; falhas de efemérides no app esperam de 1 a 15 s
  (crescendo) antes de tentar de novo.
- **Esferas exatas**: a malha de cada corpo é só um invólucro; o shader acha a esfera por raio, então a borda é
  perfeita em qualquer zoom sem subdividir nada. Granulação e vinheta são um único passe sem leitura da cena
  (~1 ms por quadro mesmo na CPU).

Medido no C++ nativo (para referência): Kepler para os 128.271 asteroides em ~5 ms (tempo real) a ~9 ms (1 ano/s).

Medido sem GPU (WARP, 1200×800, modo leve), tempo de desenho de cada parte:

| Parte | Antes | Agora |
|---|---|---|
| Via Láctea | 8,3 ms | 3,6 ms |
| Brilho do Sol na lente | 6,0 ms | ~3 ms |
| Asteroides | não apareciam (bug do Direct3D); em pontos, 9,8 ms | 1,9 ms (32 mil) |
| Terra de perto (423 px de raio): planeta / atmosfera | ~21 / ~13,5 ms | 18,7 / 12,2 ms |
| Quadro inteiro na visão geral | — | ~18 ms |

## Controles

| Ação | Como |
|---|---|
| Voar até um corpo | clique na lista, no rótulo ou na esfera; `0`–`9` (Sol a Plutão), `L` (Lua) |
| Girar / zoom | arrastar / roda do mouse |
| Reenquadrar / visão geral | `F` / `O` |
| Modo cinema / tour guiado | `C` / `T` (`→` pula a cena) |
| Eventos reais | `E` |
| Esconder a interface | `H` |
| Sair do tour, do telescópio, do cinema | `Esc` |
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
| Eclipses (validação) | NASA Eclipse Web Site, F. Espenak (catálogos de cinco milênios) |

### Créditos das imagens

| Mapa | Crédito e licença |
|---|---|
| Planetas, Lua, nuvens e luzes da Terra, anéis de Saturno | [Solar System Scope](https://www.solarsystemscope.com/textures/) — **CC BY 4.0** (baseados em dados da NASA) |
| Plutão | NASA / Johns Hopkins APL / SwRI (New Horizons) — domínio público |
| Relevo da Lua | NASA / GSFC / LRO **LOLA**, via NASA Scientific Visualization Studio ([CGI Moon Kit](https://svs.gsfc.nasa.gov/4720/)) — domínio público |
| Relevo de Marte | NASA / GSFC / MGS **MOLA** MEGDR 16 px/grau ([PDS Geosciences Node](https://pds-geosciences.wustl.edu/missions/mgs/megdr.html)) — domínio público |
| Via Láctea | ESA / Gaia / DPAC, "The colour of the sky from Gaia's Early Data Release 3" — **CC BY-SA 3.0 IGO** |

Os créditos também aparecem no app (botão **Créditos**). Técnicas: voos de câmera de van Wijk & Nuij (2003),
ruído simplex de Ashima Arts / Stefan Gustavson (MIT), tone mapping AgX e renderização com [Three.js](https://threejs.org/) (MIT).

## Limitações conhecidas

- Marte e os planetas externos usam a posição do **baricentro do sistema** (luas incluídas). A diferença
  para o centro do planeta vai de menos de 1 m (Marte) a alguns milhares de km (Plutão–Caronte).
- Orientação dos polos usa só os termos constantes da IAU. Para a Lua isso dá um erro de ~1,5° no eixo.
- O relevo da Lua e de Marte é exagerado ~2× para aparecer na escala dos mapas (4k, 3–5 km por pixel): a forma é
  real, a altura não. Os outros corpos não têm relevo.
- A Via Láctea é a imagem do Gaia (um mapa de densidade de estrelas "esticado"), com ponto de preto e contraste
  ajustados para virar céu: a forma e a cor são reais, o brilho absoluto não.
- Eclipses solares vistos do chão usam a Lua com o polo IAU aproximado; o horário do eclipse vem do catálogo de
  eventos (±1 min), mas o desenho não modela a refração nem o relevo do limbo lunar.
- Asteroides seguem **Kepler puro** (Sol + elementos osculadores de uma época). Longe da época, Júpiter
  desvia as órbitas: o erro cresce para milhares de km em anos e para muito mais em séculos.
  Os NEOs, que passam perto da Terra, são os mais afetados.
- O Emscripten do conda-forge para Windows vem com um binaryen antigo, então o `.wasm` é ligado com `-O1`
  (sem `wasm-opt`). O código C++ em si é compilado com `-O3`.

## Próximas fases

1. ~~Sistema Solar ao vivo~~ ✔
2. ~~**Núcleo C++**: integrador N-corpos simplético com pybind11 e WebAssembly, validado contra o JPL; asteroides (JPL SBDB)~~ ✔
3. ~~**Cinema**: mapas reais, luz física, atmosferas, anéis, eclipses, câmera, tour e eventos reais; mais leve~~ ✔
4. **Vizinhança estelar** em 3D (Hipparcos → Gaia DR3) com octree e transição de escala.
5. Exoplanetas (NASA Exoplanet Archive) e modelo da Via Láctea.
6. Universo profundo (SDSS / DESI) e laboratório de estatística.
