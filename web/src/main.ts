import "./style.css";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { fetchAsteroids, fetchCatalog, fetchStarField, fetchTextureManifest, type AstroEvent, type Catalog } from "./api";
import { CameraRig, type Site } from "./camera/rig";
import { sub, type Vec3 } from "./physics/vec3";
import { AsteroidCloud, GROUPS, type GroupId } from "./render/asteroids";
import { BodyView, ORBIT_RESOLUTION } from "./render/bodyView";
import { relScene } from "./render/coords";
import { angleBetween, AutoExposure, diskOverlap, smoothstep } from "./render/exposure";
import { Glare } from "./render/glare";
import { Grain } from "./render/grain";
import { LabelPlacer, type LabelCandidate } from "./render/labels";
import { AdaptiveResolution } from "./render/resolution";
import { detectGpu } from "./render/gpu";
import { ATMOSPHERE_QUALITY } from "./render/atmosphere";
import { Sky } from "./render/sky";
import { SUN_RADIANCE } from "./render/sun";
import { TextureStore } from "./render/textureStore";
import { makeBodyTexture, makeRingTexture } from "./render/textures";
import { SimClock } from "./sim/clock";
import { EphemerisCache } from "./sim/ephemerisCache";
import type { GhostSim } from "./sim/ghost";
import { Cinema } from "./ui/cinema";
import { Director } from "./ui/director";
import { EventsPanel } from "./ui/eventsPanel";
import { BODY_CAPTIONS, eventCues, introCues, OVERVIEW, tourCues } from "./ui/shots";
import { AU_KM, bodyStats, fmt, ghostRows, type Row } from "./ui/stats";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $("status");
status.textContent = "Carregando efemérides…";

const DEG = Math.PI / 180;
const SOLAR_CONSTANT = 1361; // W/m² a 1 UA
/** Quem pode tapar o Sol para quem (eclipses no shader). */
const OCCLUDERS: Record<string, string[]> = { earth: ["moon"], moon: ["earth"] };
const BODY_KEYS: Record<string, string> = {
  "0": "sun", "1": "mercury", "2": "venus", "3": "earth", "4": "mars", "5": "jupiter",
  "6": "saturn", "7": "uranus", "8": "neptune", "9": "pluto", l: "moon",
};

/** O servidor Python pode ainda estar subindo: tenta de novo por até ~1 min. */
async function loadCatalog(): Promise<Catalog> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchCatalog();
    } catch (e) {
      if (attempt >= 60) {
        status.textContent = "Não consegui falar com o servidor (/api). Ele está rodando na porta 8000?";
        throw e;
      }
      status.textContent = "Aguardando o servidor de efemérides…";
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main(): Promise<void> {
  const catalog = await loadCatalog();
  const manifest = await fetchTextureManifest().catch((e) => {
    console.warn("mapas reais indisponíveis; usando texturas procedurais", e);
    return null;
  });

  // ---------- renderizador ----------
  const canvas = $<HTMLCanvasElement>("view");
  // sem GPU de verdade o WebGL roda na CPU: aí MSAA e sprites de ponto custam caro demais
  const gpu = detectGpu();
  ATMOSPHERE_QUALITY.samples = gpu.lite ? 6 : 10; // antes de criar os corpos (vira constante no shader)
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: !gpu.lite, logarithmicDepthBuffer: true, powerPreference: "high-performance",
  });
  renderer.toneMapping = THREE.AgXToneMapping; // a cena é física; o AgX faz o papel do filme
  renderer.autoClear = false;
  const resolution = new AdaptiveResolution();
  renderer.setPixelRatio(resolution.ratio);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.001, 1e13);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.zoomSpeed = 1.2;
  controls.rotateSpeed = 0.55;
  controls.maxDistance = 400 * AU_KM;
  controls.autoRotateSpeed = 0.22; // ~1,3°/s no modo cinema
  let cameraDirty = true;
  let lastUserInput = -1e9;
  controls.addEventListener("change", () => (cameraDirty = true));
  controls.addEventListener("start", () => (lastUserInput = performance.now()));

  // ---------- corpos ----------
  const store = manifest ? new TextureStore(manifest, renderer, gpu.lite) : null;
  const labelLayer = $("labels");
  const views = new Map<string, BodyView>();
  for (const info of catalog.bodies) {
    const v = new BodyView(info, labelLayer, (id) => selectBody(id), store);
    views.set(info.id, v);
    scene.add(v.group);
    if (v.orbitLine) scene.add(v.orbitLine);
  }
  const sunBody = views.get("sun")!;
  const planets = [...views.values()].filter((v) => !v.isSun);
  if (!store) {
    // sem os mapas reais: texturas procedurais, geradas aos poucos para não travar a primeira imagem
    const queue = [...planets];
    const next = () => {
      const v = queue.shift();
      if (!v) return;
      const tex = makeBodyTexture(v.info.id);
      if (tex && gpu.lite) tex.anisotropy = 1; // na CPU a anisotropia é o que mais pesa
      if (tex) v.setFallbackMap(tex);
      setTimeout(next, 0);
    };
    setTimeout(next, 50);
  }

  const sky = new Sky(labelLayer);
  fetchStarField()
    .then((f) => {
      sky.setStars(f);
      cameraDirty = true;
    })
    .catch((e) => console.warn("céu de fundo indisponível", e));
  let milkyRequested = false;

  const glare = new Glare();
  const grain = new Grain();
  let grainT = 0;
  const clock = new SimClock(catalog.coverage.start_unix, catalog.coverage.end_unix);
  const cache = new EphemerisCache(catalog.coverage);
  const cinema = new Cinema();
  const exposure = new AutoExposure();
  const placer = new LabelPlacer();

  // ---------- câmera de cinema ----------
  const _qs = new THREE.Quaternion();
  function siteVector(v: BodyView, s: Site, out: THREE.Vector3): THREE.Vector3 {
    const lat = s.lat * DEG, lon = s.lon * DEG;
    // referencial do corpo: longitude 0 em +X, leste em −Z, norte em +Y
    const nx = Math.cos(lat) * Math.cos(lon), ny = Math.sin(lat), nz = -Math.cos(lat) * Math.sin(lon);
    out.set(nx * (v.eqRadius + s.alt), ny * (v.polRadius + s.alt), nz * (v.eqRadius + s.alt));
    return out.applyQuaternion(_qs.copy(v.orient.quaternion).multiply(v.spin.quaternion));
  }
  const rig = new CameraRig(camera, controls, {
    position: (id) => views.get(id)!.position,
    radius: (id) => views.get(id)!.eqRadius,
    frameRadius: (id) => views.get(id)!.frameRadius,
    site: (id, s, out) => siteVector(views.get(id)!, s, out),
    ringPole: (id, out) => {
      const v = views.get(id)!;
      return v.rings ? out.set(0, 1, 0).applyQuaternion(v.orient.quaternion) : null;
    },
  });
  let captionTimer = 0;
  rig.onArrive = (shot) => {
    setActiveListItem(shot.focus);
    renderInfo(true);
    if (cinema.active && !director.playing && BODY_CAPTIONS[shot.focus]) {
      cinema.caption(BODY_CAPTIONS[shot.focus]);
      clearTimeout(captionTimer);
      captionTimer = window.setTimeout(() => cinema.caption(null), 7000);
    }
  };
  const director = new Director({
    rig, clock, cinema,
    hasData: (t) => cache.has(t),
    prefetch: (shot) => {
      views.get(shot.focus)?.prefetch();
      if (shot.lookAt) views.get(shot.lookAt)?.prefetch();
    },
  });

  // ---------- asteroides (GPU) ----------
  const gmSun = sunBody.info.gm_km3_s2;
  let asteroids: AsteroidCloud | null = null;
  fetchAsteroids()
    .then((data) => {
      asteroids = new AsteroidCloud(data, gmSun, labelLayer, gpu.lite);
      scene.add(asteroids.object);
      for (const g of GROUPS) asteroids.setGroupVisible(g.id, astToggles[g.id].checked);
      $("brand-sub").textContent =
        `Sistema Solar · efemérides JPL DE440s · ${data.meta.count.toLocaleString("pt-BR")} asteroides (JPL SBDB)`;
    })
    .catch((e) => console.warn("asteroides indisponíveis", e));

  // ---------- integrador C++ (WebAssembly), carregado só quando pedido ----------
  let ghost: GhostSim | null = null;
  let ghostLoading: Promise<GhostSim> | null = null;
  const ghostMarkers = new Map<string, THREE.Sprite>();
  function ensureGhost(): Promise<GhostSim> {
    ghostLoading ??= Promise.all([import("./core"), import("./sim/ghost")]).then(async ([coreMod, ghostMod]) => {
      const core = await coreMod.loadCore();
      const g = new ghostMod.GhostSim(core, catalog.bodies);
      const ring = makeRingTexture();
      for (const info of catalog.bodies) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({
          map: ring, color: info.color, sizeAttenuation: false, depthTest: false, depthWrite: false,
          transparent: true, toneMapped: false,
        }));
        s.scale.setScalar(0.03);
        s.visible = false;
        s.renderOrder = 10;
        scene.add(s);
        ghostMarkers.set(info.id, s);
      }
      ghost = g;
      return g;
    });
    return ghostLoading;
  }

  // ---------- interface ----------
  const list = $("body-list");
  for (const info of catalog.bodies) {
    const li = document.createElement("li");
    li.dataset.id = info.id;
    if (info.kind === "moon") li.classList.add("moon");
    const key = Object.entries(BODY_KEYS).find(([, id]) => id === info.id)?.[0];
    li.innerHTML = `<span class="dot" style="background:${info.color}"></span><span class="name"></span>${key ? `<kbd>${key.toUpperCase()}</kbd>` : ""}`;
    li.querySelector(".name")!.textContent = info.name;
    li.addEventListener("click", () => selectBody(info.id));
    list.appendChild(li);
  }
  function setActiveListItem(id: string): void {
    document.querySelectorAll<HTMLLIElement>("#body-list li").forEach((li) => li.classList.toggle("active", li.dataset.id === id));
  }

  function selectBody(id: string): void {
    endIntro();
    if (director.playing) director.stop();
    rig.flyTo({ focus: id });
    setActiveListItem(id);
    renderInfo(true);
  }
  function overview(): void {
    endIntro();
    if (director.playing) director.stop();
    rig.flyTo(OVERVIEW);
    setActiveListItem("sun");
  }
  $("overview").addEventListener("click", overview);

  const toggles = {
    orbits: $<HTMLInputElement>("t-orbits"),
    labels: $<HTMLInputElement>("t-labels"),
    stars: $<HTMLInputElement>("t-stars"),
    starNames: $<HTMLInputElement>("t-starnames"),
    milky: $<HTMLInputElement>("t-milky"),
    ghosts: $<HTMLInputElement>("t-ghosts"),
    relativity: $<HTMLInputElement>("t-relativity"),
  };
  for (const t of Object.values(toggles)) t.addEventListener("change", () => (cameraDirty = true));

  const astBox = $("asteroid-groups");
  const astToggles = {} as Record<GroupId, HTMLInputElement>;
  for (const g of GROUPS) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => {
      asteroids?.setGroupVisible(g.id, input.checked);
      cameraDirty = true;
    });
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = g.color;
    label.append(input, " ", sw, ` ${g.label}`);
    astBox.appendChild(label);
    astToggles[g.id] = input;
  }

  toggles.ghosts.addEventListener("change", () => {
    if (toggles.ghosts.checked) {
      $("ghost-hint").textContent = "carregando o núcleo C++ (WebAssembly)…";
      ensureGhost()
        .then((g) => g.start(clock.t))
        .then(() => {
          $("ghost-hint").textContent = "";
          renderInfo(true);
        })
        .catch((e) => {
          $("ghost-hint").textContent = `núcleo indisponível: ${String(e)}`;
        });
    } else {
      ghost?.stop();
      renderInfo(true);
    }
  });
  toggles.relativity.addEventListener("change", () => {
    ghost?.setRelativity(toggles.relativity.checked);
    renderInfo(true);
  });

  // relógio
  const playBtn = $("play");
  const updateTimeUi = () => {
    playBtn.textContent = clock.paused ? "▶" : "⏸";
    $("rate").textContent = clock.rateLabel;
    cameraDirty = true;
  };
  playBtn.addEventListener("click", () => { clock.paused = !clock.paused; updateTimeUi(); });
  $("faster").addEventListener("click", () => { clock.faster(); updateTimeUi(); });
  $("slower").addEventListener("click", () => { clock.slower(); updateTimeUi(); });
  $("now").addEventListener("click", () => { clock.now(); updateTimeUi(); });
  $<HTMLInputElement>("jump").addEventListener("change", (ev) => {
    const val = (ev.target as HTMLInputElement).value;
    if (val) clock.set(new Date(val).getTime() / 1000);
    cameraDirty = true;
  });
  updateTimeUi();

  // modos de cinema
  const eventsPanel = new EventsPanel((ev) => playEvent(ev));
  let uiHidden = false;
  let modeRestore: { rate: number; cinema: boolean } | null = null;

  function updateModeButtons(): void {
    $("m-cinema").classList.toggle("on", cinema.active);
    $("m-tour").classList.toggle("on", director.name === "tour");
    $("m-events").classList.toggle("on", eventsPanel.open);
    $("m-hide").classList.toggle("on", uiHidden);
  }
  function setCinema(on: boolean): void {
    cinema.setActive(on);
    if (!on) cinema.caption(null);
    lastUserInput = -1e9;
    updateModeButtons();
  }
  function setUiHidden(on: boolean): void {
    uiHidden = on;
    document.body.classList.toggle("ui-hidden", on);
    updateModeButtons();
  }
  function playSequence(name: string, cues: Parameters<Director["play"]>[1]): void {
    endIntro();
    const restore = modeRestore ?? { rate: clock.rate, cinema: cinema.active };
    modeRestore = restore;
    eventsPanel.toggle(false);
    cinema.setActive(true);
    director.play(name, cues, () => {
      modeRestore = null;
      if (name === "tour") clock.setRate(restore.rate);
      cinema.setActive(restore.cinema);
      updateTimeUi();
      updateModeButtons();
    });
    updateTimeUi();
    updateModeButtons();
  }
  function toggleTour(): void {
    if (director.name === "tour") director.stop();
    else playSequence("tour", tourCues(asteroids?.count ?? null));
  }
  function playEvent(ev: AstroEvent): void {
    playSequence("event", eventCues(ev));
    cinema.toast(`${ev.title} — Esc para sair, → para pular`);
  }
  function toggleEvents(): void {
    eventsPanel.toggle(undefined, clock.t);
    updateModeButtons();
  }
  $("m-cinema").addEventListener("click", () => setCinema(!cinema.active));
  $("m-tour").addEventListener("click", toggleTour);
  $("m-events").addEventListener("click", toggleEvents);
  $("m-hide").addEventListener("click", () => setUiHidden(!uiHidden));
  $("events-close").addEventListener("click", () => updateModeButtons());

  // créditos
  const credits = [
    "Efemérides: NASA/JPL DE440s (Park et al. 2021), lidas com Skyfield",
    "Estrelas: catálogo Hipparcos (ESA 1997), via VizieR/CDS",
    "Asteroides: JPL Small-Body Database (NASA/JPL)",
    "Eventos: calculados com Skyfield sobre a DE440s; conferidos com o catálogo de eclipses da NASA (F. Espenak)",
    ...(manifest?.credits ?? []),
    "Voo da câmera: J. van Wijk & W. Nuij (2003), \"Smooth and efficient zooming and panning\"",
    "Ruído simplex: Ashima Arts / Stefan Gustavson (MIT) · Three.js (MIT)",
  ];
  const creditList = $("credit-list");
  for (const c of credits) {
    const li = document.createElement("li");
    li.textContent = c;
    creditList.appendChild(li);
  }
  const creditsBox = $("credits");
  $("m-credits").addEventListener("click", () => creditsBox.classList.remove("hidden"));
  $("credits-close").addEventListener("click", () => creditsBox.classList.add("hidden"));
  creditsBox.addEventListener("click", (e) => {
    if (e.target === creditsBox) creditsBox.classList.add("hidden");
  });

  // teclado
  window.addEventListener("keydown", (ev) => {
    if ((ev.target as HTMLElement).tagName === "INPUT" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const k = ev.key.toLowerCase();
    if (introPending && k !== "escape") skipIntro();
    if (ev.code === "Space") { clock.paused = !clock.paused; ev.preventDefault(); updateTimeUi(); }
    else if (ev.key === "+" || ev.key === "=") { clock.faster(); updateTimeUi(); }
    else if (ev.key === "-") { clock.slower(); updateTimeUi(); }
    else if (k === "n") { clock.now(); updateTimeUi(); }
    else if (k === "c") setCinema(!cinema.active);
    else if (k === "t") toggleTour();
    else if (k === "e") toggleEvents();
    else if (k === "h") setUiHidden(!uiHidden);
    else if (k === "f") rig.flyTo({ focus: rig.focusId });
    else if (k === "o") overview();
    else if (ev.key === "ArrowRight" && director.playing) director.skip();
    else if (ev.key === "Escape") escape();
    else if (BODY_KEYS[k]) selectBody(BODY_KEYS[k]);
  });
  function escape(): void {
    if (introPending) skipIntro();
    else if (!creditsBox.classList.contains("hidden")) creditsBox.classList.add("hidden");
    else if (director.playing) director.stop();
    else if (rig.mode === "telescope") rig.flyTo({ focus: rig.focusId });
    else if (eventsPanel.open) eventsPanel.toggle(false);
    else if (cinema.active) setCinema(false);
    else if (uiHidden) setUiHidden(false);
    updateModeButtons();
  }

  // clique numa esfera foca; arrastar numa tomada de telescópio volta ao modo livre
  const raycaster = new THREE.Raycaster();
  let downAt: [number, number] | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    downAt = [e.clientX, e.clientY];
    lastUserInput = performance.now();
    if (introPending) skipIntro();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
    downAt = null;
    if (moved > 6) {
      if (rig.mode === "telescope" && !director.playing) rig.flyTo({ focus: rig.focusId });
      return;
    }
    const ndc = new THREE.Vector2((e.clientX / W) * 2 - 1, -(e.clientY / H) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects([...views.values()].map((v) => v.mesh));
    if (hits.length) selectBody(hits[0].object.userData.bodyId as string);
  });
  canvas.addEventListener("wheel", () => (lastUserInput = performance.now()), { passive: true });

  // ---------- abertura ----------
  let introPending = true;
  function startIntro(): void {
    rig.jumpTo({ ...OVERVIEW, distance: 40 * AU_KM });
    cinema.setActive(true);
    cinema.titleCard(true);
    window.setTimeout(() => cinema.titleCard(false), 3600);
    window.setTimeout(() => {
      if (introPending) director.play("intro", introCues(), () => endIntro());
    }, 1400);
  }
  function endIntro(): void {
    if (!introPending) return;
    introPending = false;
    cinema.titleCard(false);
    cinema.setActive(false);
    updateModeButtons();
  }
  function skipIntro(): void {
    if (!introPending) return;
    if (director.name === "intro") director.stop();
    rig.finish();
    endIntro();
  }

  // ---------- painel de informações ----------
  let lastInfo = 0;
  let lastInfoHtml = "";
  function irradianceOf(v: BodyView): number {
    const p = v.position, s = sunBody.position;
    return (AU_KM / Math.hypot(p[0] - s[0], p[1] - s[1], p[2] - s[2])) ** 2;
  }
  function cameraEcliptic(origin: Vec3): Vec3 {
    return [origin[0] + camera.position.x, origin[1] - camera.position.z, origin[2] + camera.position.y];
  }
  /** Fração do disco solar visível de um ponto (planetas e luas na frente tapam). */
  function sunVisibilityFrom(p: Vec3): number {
    const s = sunBody.position;
    const sx = s[0] - p[0], sy = s[1] - p[1], sz = s[2] - p[2];
    const ds = Math.hypot(sx, sy, sz);
    if (ds < sunBody.eqRadius) return 1;
    const rs = Math.asin(Math.min(1, sunBody.eqRadius / ds));
    let vis = 1;
    for (const v of planets) {
      const q = v.position;
      const ox = q[0] - p[0], oy = q[1] - p[1], oz = q[2] - p[2];
      const d = Math.hypot(ox, oy, oz);
      if (d >= ds || d < v.eqRadius * 1.0001) continue;
      const ro = Math.asin(Math.min(1, v.eqRadius / d));
      const sep = angleBetween(sx, sy, sz, ox, oy, oz);
      if (sep < rs + ro) vis *= 1 - diskOverlap(rs, ro, sep);
    }
    return vis;
  }
  /**
   * A penumbra de o (o cone de sombra parcial, visto do Sol) alcança v agora? Quase nunca: só perto
   * de eclipses. Fora disso o shader nem olha os ocultadores (o laço por pixel custava ~2 ms sem GPU).
   */
  function canShadow(o: BodyView, v: BodyView): boolean {
    const s = sunBody.position, q = o.position, b = v.position;
    const ax = q[0] - s[0], ay = q[1] - s[1], az = q[2] - s[2];
    const dso = Math.hypot(ax, ay, az);
    const wx = b[0] - q[0], wy = b[1] - q[1], wz = b[2] - q[2];
    const x = (wx * ax + wy * ay + wz * az) / dso; // quanto v está atrás de o, ao longo do eixo Sol → o
    if (x < -v.eqRadius) return false;
    const rho = Math.sqrt(Math.max(0, wx * wx + wy * wy + wz * wz - x * x)); // distância de v ao eixo
    const penumbra = o.eqRadius + (Math.max(x, 0) * (sunBody.eqRadius + o.eqRadius)) / dso;
    return rho < (penumbra + v.eqRadius) * 1.02;
  }
  /** Fração iluminada do disco, vista da câmera. */
  function litFraction(v: BodyView, cam: Vec3): number {
    const p = v.position, s = sunBody.position;
    const a = angleBetween(s[0] - p[0], s[1] - p[1], s[2] - p[2], cam[0] - p[0], cam[1] - p[1], cam[2] - p[2]);
    return (1 + Math.cos(a)) / 2;
  }

  function renderInfo(force = false): void {
    const now = performance.now();
    if (!force && now - lastInfo < 300) return;
    lastInfo = now;
    const v = views.get(rig.targetId)!;
    $("info-title").textContent = v.info.name;
    $("info-note").textContent = v.info.note;
    const rows: Row[] = bodyStats(v, views);
    if (v.hasState && !v.isSun) {
      const E = irradianceOf(v);
      const cam = cameraEcliptic(rig.origin);
      const ecl = sunVisibilityFrom(v.position);
      rows.push(["section", "Luz"]);
      rows.push(["Luz do Sol aqui", `${fmt(SOLAR_CONSTANT * E, E < 0.1 ? 2 : 0)} W/m²`]);
      rows.push(["Disco iluminado (desta vista)", `${fmt(litFraction(v, cam) * 100, 0)}%`]);
      if (ecl < 0.9999) rows.push(["Sol visível do centro (eclipse)", `${fmt(ecl * 100, 1)}%`]);
    }
    const gh = ghost as GhostSim | null;
    if (gh?.ready && toggles.ghosts.checked) {
      rows.push(...ghostRows(v, gh, catalog.bodies.findIndex((b) => b.id === v.info.id)));
    }
    const html = rows
      .map(([k, val]) => (k === "section" ? `<div class="section">${val}</div>` : `<dt>${k}</dt><dd>${val}</dd>`))
      .join("");
    // com o relógio parado quase nada muda: refazer o HTML 3× por segundo só custaria layout
    if (html !== lastInfoHtml) $("info-rows").innerHTML = lastInfoHtml = html;
  }

  // ---------- laço principal ----------
  let W = innerWidth, H = innerHeight;
  function resize(): void {
    W = innerWidth;
    H = innerHeight;
    renderer.setPixelRatio(resolution.ratio);
    renderer.setSize(W, H, false);
    renderer.getDrawingBufferSize(ORBIT_RESOLUTION.value);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    cameraDirty = true;
  }
  window.addEventListener("resize", resize);
  resize();

  const tmp = new THREE.Vector3();
  const sunWorld = new THREE.Vector3();
  const sunViewPos = new THREE.Vector3();
  const glarePx = new THREE.Vector2();
  const occl = [new THREE.Vector4(), new THREE.Vector4()];
  const lighting = {
    sunWorld, sunView: sunViewPos, camWorld: camera.position, irradiance: 1,
    occluders: [] as THREE.Vector4[], time: 0, cameraSunVisibility: 1,
  };
  const screenPos = new Map<string, [number, number] | null>();
  function project(world: THREE.Vector3): [number, number] | null {
    tmp.copy(world).applyMatrix4(camera.matrixWorldInverse);
    if (tmp.z > -1e-9) return null; // atrás da câmera
    tmp.applyMatrix4(camera.projectionMatrix);
    return [(tmp.x * 0.5 + 0.5) * W, (-tmp.y * 0.5 + 0.5) * H];
  }
  const utcFmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const localFmt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
  const textCache = new Map<string, string>();
  const setText = (id: string, text: string) => {
    if (textCache.get(id) === text) return;
    textCache.set(id, text);
    $(id).textContent = text;
  };

  let ready = false;
  let lastFrame = performance.now();
  let lastRender = 0;
  let lastOrbit = -1e9;
  let lastPerf = 0;
  let frames = 0;

  function frame(now: number): void {
    requestAnimationFrame(frame);
    step(now);
  }

  function step(now: number): void {
    // o tempo nunca anda para trás (relógios de abas diferentes, quadros avançados à mão)
    const dtMs = Math.max(0, now - lastFrame);
    lastFrame = Math.max(lastFrame, now);
    const dt = Math.min(0.25, dtMs / 1000);
    if (dtMs > 0 && resolution.sample(dtMs, now)) resize();

    clock.tick(dt);
    cache.update(clock.t, clock.effectiveRate);
    let all = true;
    for (const v of views.values()) {
      const ok = cache.state(v.info.id, clock.t, v.state);
      v.hasState ||= ok;
      all &&= v.hasState;
    }
    if (!all) {
      status.textContent = cache.lastError ? `Erro: ${cache.lastError}` : "Carregando efemérides…";
      return;
    }
    if (!ready) {
      ready = true;
      status.textContent = "";
      startIntro();
    }
    // depois da abertura, os corpos ficam na última posição conhecida enquanto a janela nova chega;
    // se o servidor falhou, diz isso (senão pareceria que o Sistema Solar parou sozinho)
    setText("status", cache.lastError && !cache.has(clock.t) ? `Sem efemérides para este instante (${cache.lastError}); tentando de novo…` : "");

    for (const v of views.values()) v.updateRotation(clock.t);
    director.update(now);
    const origin = rig.update(now);
    if (rig.mode === "free") {
      controls.autoRotate = cinema.active && now - lastUserInput > 9000;
      controls.update(dt);
    }

    // nada mudou? (relógio parado, câmera parada) — redesenha só de vez em quando
    let fading = false;
    for (const v of planets) fading ||= v.fading;
    const busy = !clock.paused || rig.mode !== "free" || cameraDirty || director.playing || exposure.adapting ||
      (store?.pendingCount ?? 0) > 0 || controls.autoRotate || fading;
    if (!busy && now - lastRender < 250) return;
    if (busy) grainT = now / 1000; // parado, o grão também para (senão a imagem "ferve" a 4 Hz)
    cameraDirty = false;
    lastRender = now;
    frames++;

    // corpos relativos à origem flutuante
    for (const v of views.values()) {
      relScene(v.state, origin, v.group.position);
      v.updateScale(camera, H);
    }
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();

    // luz: Sol, irradiância, eclipses
    const camEcl = cameraEcliptic(origin);
    const camSunVis = sunVisibilityFrom(camEcl);
    const sunPos = sunBody.position;
    sunWorld.copy(sunBody.group.position);
    sunViewPos.copy(sunWorld).applyMatrix4(camera.matrixWorldInverse);
    lighting.time = now / 1000;
    lighting.cameraSunVisibility = camSunVis;
    sunBody.updateLighting(lighting);
    const expo = exposure.value;
    for (const v of planets) {
      const p = v.position;
      const E = (AU_KM / Math.hypot(p[0] - sunPos[0], p[1] - sunPos[1], p[2] - sunPos[2])) ** 2;
      // um corpo minúsculo na tela vira um "ponto" que precisa ser visto, como uma estrela
      const need = Math.max(1, 0.4 / (E * v.albedo * expo));
      lighting.irradiance = E * (1 + (need - 1) * smoothstep(1, 2, v.displayScale));
      lighting.occluders.length = 0;
      for (const id of OCCLUDERS[v.info.id] ?? []) {
        const o = views.get(id)!;
        if (!canShadow(o, v)) continue;
        tmp.copy(o.group.position).applyMatrix4(camera.matrixWorldInverse);
        lighting.occluders.push(occl[lighting.occluders.length].set(tmp.x, tmp.y, tmp.z, o.eqRadius));
      }
      v.updateLighting(lighting);
      v.updateTextures(now);
    }

    // exposição: mede o assunto (ou o Sol, se ele domina a tela)
    const subject = views.get(rig.subjectId) ?? sunBody;
    const sunScreen = project(sunWorld);
    const sunOnScreen = sunScreen !== null && sunScreen[0] > -W * 0.2 && sunScreen[0] < W * 1.2 && sunScreen[1] > -H * 0.2 && sunScreen[1] < H * 1.2;
    const sunW = sunOnScreen ? smoothstep(0.05, 0.3, (2 * sunBody.pixelRadius) / H) : 0;
    const sunExp = 2.5 / (SUN_RADIANCE * Math.max(camSunVis, 0.08));
    let planetExp = 2;
    if (!subject.isSun) {
      const big = smoothstep(0.02, 0.2, subject.pixelRadius / H);
      const k = litFraction(subject, camEcl);
      const ecl = sunVisibilityFrom(subject.position);
      const m = irradianceOf(subject) * subject.albedo * (1 + (Math.max(k, 0.12) - 1) * big) * (1 + (Math.max(ecl, 0.01) - 1) * big);
      planetExp = 0.5 / Math.pow(m, 0.85); // assunto claro, mas com folga para nuvens e gelo
    }
    exposure.update(Math.exp(Math.log(planetExp) + (Math.log(sunExp) - Math.log(planetExp)) * sunW), dt);
    renderer.toneMappingExposure = exposure.value;

    // ofuscamento da lente
    const pr = renderer.getPixelRatio();
    let glareI = 0;
    if (sunScreen) {
      const ds = Math.hypot(sunPos[0] - camEcl[0], sunPos[1] - camEcl[1], sunPos[2] - camEcl[2]);
      const off = Math.hypot(Math.max(0, -sunScreen[0], sunScreen[0] - W), Math.max(0, -sunScreen[1], sunScreen[1] - H)) / H;
      glareI = Math.min(3, (AU_KM / ds) ** 2 * exposure.value * 0.35) * camSunVis * (1 - smoothstep(0, 0.35, off)) * (1 - 0.85 * sunW);
      glarePx.set(sunScreen[0] * pr, (H - sunScreen[1]) * pr);
    } else {
      glarePx.set(-1e6, -1e6);
    }
    glare.update(glarePx, sunBody.pixelRadius * sunBody.displayScale * pr, glareI, W * pr, H * pr);

    // céu: a exposição muda pouco o céu, de propósito (senão as estrelas sumiriam perto de qualquer planeta)
    const skyK = Math.sqrt(exposure.value / 2);
    sky.update(camera, {
      starGain: Math.min(2.2, Math.max(0.05, skyK)),
      milkyGain: 0.32 * Math.min(1.6, Math.max(0.05, skyK)),
      showStars: toggles.stars.checked,
      showMilky: toggles.milky.checked,
      sunPx: glarePx, glare: glareI, width: W * pr, height: H * pr, pixelRatio: pr,
    });
    if (!milkyRequested && store && manifest?.sky && frames > 30) {
      milkyRequested = true;
      store.load(manifest.sky.file, { srgb: false })
        .then((tex) => {
          sky.setMilkyWay(tex, manifest.sky.encoding);
          cameraDirty = true;
        })
        .catch((e) => console.warn("Via Láctea indisponível", e));
    }

    // órbitas osculadoras com rastro
    const fast = Math.abs(clock.effectiveRate) >= 60;
    if (fast || now - lastOrbit > 250) {
      lastOrbit = now;
      for (const v of planets) {
        const parent = v.info.parent ? views.get(v.info.parent) : undefined;
        if (!parent || !v.orbitLine) continue;
        v.setOrbit(sub(v.position, parent.position), sub(v.velocity, parent.velocity), parent.info.gm_km3_s2 + v.info.gm_km3_s2);
      }
    }
    const tanHalf = Math.tan((camera.fov * DEG) / 2);
    for (const v of planets) {
      if (!v.orbitLine) continue;
      const parent = views.get(v.info.parent!)!;
      relScene(parent.state, origin, v.orbitLine.position);
      const orbitPx = (v.orbitLine.position.distanceTo(v.group.position) / Math.max(1e-9, camera.position.distanceTo(v.orbitLine.position))) / (2 * tanHalf) * H;
      const closeUp = v.info.id === rig.focusId && rig.mode === "free" && camera.position.length() < v.eqRadius * 300;
      v.orbitLine.visible = toggles.orbits.checked && !closeUp && rig.mode !== "telescope" && (v.info.kind !== "moon" || orbitPx > 30);
      v.setOrbitOpacity(cinema.active ? 0.3 : 0.6);
    }

    // asteroides: um uniform por quadro, a GPU resolve Kepler para todos
    if (asteroids) {
      relScene(sunBody.state, origin, asteroids.object.position);
      asteroids.update(clock.t, clock.currentRate, pr, cinema.active ? 0.6 : 1);
    }

    // fantasmas: onde o integrador C++ acha que cada corpo está
    const gh = ghost as GhostSim | null;
    if (gh) {
      const on = toggles.ghosts.checked && gh.ready;
      if (on) gh.update(clock.t);
      catalog.bodies.forEach((b, i) => {
        const m = ghostMarkers.get(b.id)!;
        m.visible = on;
        if (on) relScene(gh.position(i), origin, m.position);
      });
    }

    // rótulos (sem amontoar)
    if (toggles.labels.checked && !cinema.active && !uiHidden) {
      const cands: LabelCandidate[] = [];
      screenPos.clear();
      for (const v of views.values()) screenPos.set(v.info.id, project(v.group.position));
      for (const v of views.values()) {
        const p = screenPos.get(v.info.id);
        if (!p) continue;
        if (v.info.kind === "moon") {
          const pp = screenPos.get(v.info.parent!);
          if (pp && Math.hypot(p[0] - pp[0], p[1] - pp[1]) < 24) continue;
        }
        const rPx = v.pixelRadius * v.displayScale;
        const off = Math.max(5, rPx * 0.72);
        const pri = v.info.id === rig.targetId ? 100 : v.isSun ? 60 : v.info.kind === "planet" ? 50 : v.info.kind === "dwarf" ? 40 : 30;
        cands.push({ el: v.label, x: p[0], y: p[1], priority: pri, dx: off, dy: -off - 14 });
      }
      if (asteroids) {
        for (let i = 0; i < asteroids.labels.length; i++) {
          const a = asteroids.labels[i];
          if (!asteroids.isIndexVisible(a.index)) continue;
          const h = asteroids.labelPosition(i, clock.t);
          const p = project(relScene([sunPos[0] + h[0], sunPos[1] + h[1], sunPos[2] + h[2]], origin, tmp).clone());
          if (p) cands.push({ el: a.el, x: p[0], y: p[1], priority: 10, dx: 4, dy: -14 });
        }
      }
      if (toggles.starNames.checked && toggles.stars.checked) {
        for (const s of sky.labels) {
          const p = project(tmp.copy(s.dir).multiplyScalar(Sky.radius).add(camera.position));
          if (p) cands.push({ el: s.el, x: p[0], y: p[1], priority: 5, dx: 5, dy: -6 });
        }
      }
      placer.place(cands);
    } else {
      placer.hideAll();
    }

    // desenho: céu, cena, lente
    renderer.clear();
    renderer.render(sky.scene, camera);
    renderer.clearDepth();
    renderer.render(scene, camera);
    if (glare.mesh.visible) renderer.render(glare.scene, glare.camera);
    grain.update(grainT, cinema.active ? 0.045 : 0.03, cinema.active ? 0.3 : 0.16, W * pr, H * pr);
    renderer.render(grain.scene, grain.camera);

    // DOM: só o que mudou
    const date = new Date(clock.t * 1000);
    setText("date-utc", `${utcFmt.format(date)} UTC`);
    setText("date-local", `${localFmt.format(date)}${cache.loading ? " · carregando…" : ""}`);
    setText("rate", clock.paused ? "pausado" : clock.rateLabel);
    if (cinema.active) setText("cine-date", `${utcFmt.format(date)} UTC  ·  ${clock.paused ? "pausado" : clock.rateLabel}`);
    renderInfo();
    if (now - lastPerf > 1000) {
      lastPerf = now;
      const fps = 1000 / resolution.frameMs;
      setText("perf", `${fmt(fps, 0)} fps · ${fmt(pr, 2)}× pixels · exposição ${exposure.value < 0.01 ? exposure.value.toExponential(1) : fmt(exposure.value, 2)}${gpu.lite ? " · modo leve (sem GPU)" : ""}`);
      if (asteroids) {
        setText("asteroid-perf", gpu.lite
          ? `Modo leve: ${asteroids.drawn.toLocaleString("pt-BR")} de ${asteroids.count.toLocaleString("pt-BR")} órbitas de Kepler por quadro, num shader emulado na CPU`
          : `GPU: ${asteroids.count.toLocaleString("pt-BR")} órbitas de Kepler por quadro, zero CPU`);
      }
      if (eventsPanel.open) eventsPanel.highlight(clock.t);
    }
  }
  requestAnimationFrame(frame);

  // ganchos de depuração (só no servidor de desenvolvimento): avançar quadros com a aba em segundo plano
  if (import.meta.env.DEV) {
    let fakeNow = performance.now();
    Object.assign(window, {
      __universe: {
        step: (n = 1, dtMs = 1000 / 60) => {
          fakeNow = Math.max(fakeNow, performance.now());
          for (let i = 0; i < n; i++) {
            fakeNow += dtMs;
            step(fakeNow);
          }
        },
        rig, clock, director, exposure, views, cinema, eventsPanel, camera, renderer, gpu, sky, scene, store, glare, grain,
        get asteroids() { return asteroids; },
        selectBody, playEvent, toggleTour, setCinema, skipIntro,
      },
    });
  }
}

main();
