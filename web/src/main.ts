import "./style.css";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { fetchAsteroids, fetchBrightStars, fetchCatalog, type Catalog } from "./api";
import { loadCore } from "./core";
import { AsteroidCloud, GROUPS, type GroupId } from "./render/asteroids";
import { GhostSim } from "./sim/ghost";
import { orbitPolyline } from "./physics/kepler";
import { lerp, sub, type Vec3 } from "./physics/vec3";
import { BodyView, ORBIT_POINTS } from "./render/bodyView";
import { relScene } from "./render/coords";
import { Sky } from "./render/sky";
import { makeBodyTexture, makeRingTexture } from "./render/textures";
import { SimClock } from "./sim/clock";
import { EphemerisCache } from "./sim/ephemerisCache";
import { AU_KM, bodyStats, ghostRows } from "./ui/stats";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $("status");
status.textContent = "Carregando efemérides…";

const FOCUS_TRANSITION_MS = 1400;
const ORBIT_REFRESH_MS = 200;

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

  // ---------- cena ----------
  const canvas = $<HTMLCanvasElement>("view");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.autoClear = false;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.001, 1e13);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.zoomSpeed = 1.4;
  controls.maxDistance = 400 * AU_KM;

  scene.add(new THREE.AmbientLight(0xffffff, 0.04));
  const sunLight = new THREE.PointLight(0xffffff, 2.6, 0, 0);

  const labelLayer = $("labels");
  const views = new Map<string, BodyView>();
  for (const info of catalog.bodies) {
    const v = new BodyView(info, labelLayer, (id) => focusOn(id));
    views.set(info.id, v);
    scene.add(v.group);
    if (v.orbitLine) scene.add(v.orbitLine);
  }
  views.get("sun")!.group.add(sunLight);

  // texturas procedurais geradas aos poucos para não travar a primeira imagem
  const textureQueue = [...views.values()];
  const nextTexture = () => {
    const v = textureQueue.shift();
    if (!v) return;
    const tex = makeBodyTexture(v.info.id);
    if (tex) v.setTexture(tex);
    setTimeout(nextTexture, 0);
  };
  setTimeout(nextTexture, 50);

  let sky: Sky | null = null;
  fetchBrightStars()
    .then((cat) => (sky = new Sky(cat, labelLayer)))
    .catch((e) => console.warn("céu de fundo indisponível", e));

  const clock = new SimClock(catalog.coverage.start_unix, catalog.coverage.end_unix);
  const cache = new EphemerisCache(catalog.coverage);

  // ---------- núcleo C++ (WebAssembly): asteroides e integrador ----------
  const gmSun = catalog.bodies.find((b) => b.id === "sun")!.gm_km3_s2;
  let asteroids: AsteroidCloud | null = null;
  let ghost: GhostSim | null = null;
  const ghostMarkers = new Map<string, THREE.Sprite>();
  const coreReady = loadCore();
  Promise.all([coreReady, fetchAsteroids()])
    .then(([core, data]) => {
      asteroids = new AsteroidCloud(core, data, gmSun, labelLayer);
      scene.add(asteroids.points);
      $("brand-sub").textContent += ` · ${data.meta.count.toLocaleString("pt-BR")} asteroides (JPL SBDB)`;
      for (const g of GROUPS) asteroids.setGroupVisible(g.id, astToggles[g.id].checked);
    })
    .catch((e) => console.warn("asteroides indisponíveis", e));
  coreReady
    .then((core) => {
      ghost = new GhostSim(core, catalog.bodies);
      const ring = makeRingTexture();
      for (const info of catalog.bodies) {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({
          map: ring, color: info.color, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true,
        }));
        s.scale.setScalar(0.03);
        s.visible = false;
        s.renderOrder = 10;
        scene.add(s);
        ghostMarkers.set(info.id, s);
      }
    })
    .catch((e) => console.warn("núcleo WebAssembly indisponível", e));

  // ---------- foco e origem flutuante ----------
  let focusId = "sun";
  let fromId = "sun";
  let transitionStart = -Infinity;
  let fromDist = 0;
  let toDist = 0;
  let transitionPending = false;
  const overviewDistance = 9 * AU_KM;

  camera.position.set(0, Math.sin(0.9), Math.cos(0.9)).multiplyScalar(overviewDistance);

  function defaultDistance(id: string): number {
    const r = views.get(id)!.info.radius_km;
    return id === "sun" ? r * 14 : r * 5;
  }

  function focusOn(id: string, distance = defaultDistance(id)): void {
    fromId = focusId;
    focusId = id;
    transitionStart = performance.now();
    fromDist = camera.position.length();
    toDist = distance;
    transitionPending = true;
    controls.minDistance = 0;
    document.querySelectorAll<HTMLLIElement>("#body-list li").forEach((li) => li.classList.toggle("active", li.dataset.id === id));
    renderInfo(true);
  }

  function easing(k: number): number {
    return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  }

  function currentOrigin(now: number): Vec3 {
    const to = views.get(focusId)!.position;
    const k = Math.min(1, (now - transitionStart) / FOCUS_TRANSITION_MS);
    if (k >= 1) {
      // aplica a distância final mesmo se nenhum quadro caiu durante a transição
      if (transitionPending) {
        transitionPending = false;
        camera.position.setLength(toDist);
      }
      controls.minDistance = views.get(focusId)!.info.radius_km * 1.05;
      return to;
    }
    const e = easing(k);
    const dist = Math.exp(Math.log(fromDist) + (Math.log(toDist) - Math.log(fromDist)) * e);
    camera.position.setLength(dist);
    return lerp(views.get(fromId)!.position, to, e);
  }

  // ---------- UI ----------
  const list = $("body-list");
  for (const info of catalog.bodies) {
    const li = document.createElement("li");
    li.dataset.id = info.id;
    if (info.kind === "moon") li.classList.add("moon");
    li.innerHTML = `<span class="dot" style="background:${info.color}"></span>${info.name}`;
    li.addEventListener("click", () => focusOn(info.id));
    list.appendChild(li);
  }
  $("overview").addEventListener("click", () => focusOn("sun", overviewDistance));

  const toggles = {
    orbits: $<HTMLInputElement>("t-orbits"),
    labels: $<HTMLInputElement>("t-labels"),
    stars: $<HTMLInputElement>("t-stars"),
    starNames: $<HTMLInputElement>("t-starnames"),
    ghosts: $<HTMLInputElement>("t-ghosts"),
    relativity: $<HTMLInputElement>("t-relativity"),
  };

  // filtros de asteroides, um por grupo orbital
  const astBox = $("asteroid-groups");
  const astToggles = {} as Record<GroupId, HTMLInputElement>;
  for (const g of GROUPS) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => asteroids?.setGroupVisible(g.id, input.checked));
    label.append(input, ` `, Object.assign(document.createElement("span"), { className: "swatch", style: `background:${g.color}` }), ` ${g.label}`);
    astBox.appendChild(label);
    astToggles[g.id] = input;
  }

  toggles.ghosts.addEventListener("change", () => {
    if (!ghost) return;
    if (toggles.ghosts.checked) void ghost.start(clock.t);
    else ghost.stop();
    renderInfo(true);
  });
  toggles.relativity.addEventListener("change", () => {
    if (!ghost) return;
    ghost.setRelativity(toggles.relativity.checked);
    renderInfo(true);
  });

  const playBtn = $("play");
  const updateTimeUi = () => {
    playBtn.textContent = clock.paused ? "▶" : "⏸";
    $("rate").textContent = clock.rateLabel;
  };
  playBtn.addEventListener("click", () => { clock.paused = !clock.paused; updateTimeUi(); });
  $("faster").addEventListener("click", () => { clock.faster(); updateTimeUi(); });
  $("slower").addEventListener("click", () => { clock.slower(); updateTimeUi(); });
  $("now").addEventListener("click", () => { clock.now(); updateTimeUi(); });
  $<HTMLInputElement>("jump").addEventListener("change", (ev) => {
    const val = (ev.target as HTMLInputElement).value;
    if (val) clock.set(new Date(val).getTime() / 1000);
  });
  window.addEventListener("keydown", (ev) => {
    if ((ev.target as HTMLElement).tagName === "INPUT") return;
    if (ev.code === "Space") { clock.paused = !clock.paused; ev.preventDefault(); }
    else if (ev.key === "+" || ev.key === "=") clock.faster();
    else if (ev.key === "-") clock.slower();
    else if (ev.key.toLowerCase() === "n") clock.now();
    else return;
    updateTimeUi();
  });
  updateTimeUi();

  const utcFmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const localFmt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });

  let lastInfo = 0;
  function renderInfo(force = false): void {
    const now = performance.now();
    if (!force && now - lastInfo < 250) return;
    lastInfo = now;
    const v = views.get(focusId)!;
    $("info-title").textContent = v.info.name;
    $("info-note").textContent = v.info.note;
    const rows = bodyStats(v, views);
    if (ghost?.ready && toggles.ghosts.checked) {
      rows.push(...ghostRows(v, ghost, catalog.bodies.findIndex((b) => b.id === v.info.id)));
    }
    $("info-rows").innerHTML = rows
      .map(([k, val]) => (k === "section" ? `<div class="section">${val}</div>` : `<dt>${k}</dt><dd>${val}</dd>`))
      .join("");
  }

  // clique numa esfera também foca
  const raycaster = new THREE.Raycaster();
  let downAt: [number, number] | null = null;
  canvas.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
  canvas.addEventListener("pointerup", (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
    const ndc = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects([...views.values()].map((v) => v.mesh));
    if (hits.length) focusOn(hits[0].object.userData.bodyId as string);
  });

  // ---------- laço principal ----------
  function resize(): void {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);
  resize();

  const tmp = new THREE.Vector3();
  const screen = new Map<string, [number, number] | null>();
  function project(world: THREE.Vector3): [number, number] | null {
    tmp.copy(world).project(camera);
    if (tmp.z > 1 || tmp.z < -1) return null;
    return [(tmp.x * 0.5 + 0.5) * innerWidth, (-tmp.y * 0.5 + 0.5) * innerHeight];
  }

  let lastFrame = performance.now();
  let lastOrbit = 0;
  let lastSimForOrbit = NaN;
  let lastPerf = 0;
  let ready = false;

  function frame(now: number): void {
    requestAnimationFrame(frame);
    const dt = Math.min(0.25, (now - lastFrame) / 1000);
    lastFrame = now;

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
      focusOn("sun", overviewDistance);
      transitionStart = -Infinity;
    }

    const origin = currentOrigin(now);
    controls.update();

    // corpos
    const vh = renderer.domElement.clientHeight;
    for (const v of views.values()) {
      relScene(v.state, origin, v.group.position);
      v.updateRotation(clock.t);
      v.updateScale(camera, vh);
    }

    // órbitas osculadoras (recalculadas algumas vezes por segundo)
    if (now - lastOrbit > ORBIT_REFRESH_MS || Math.abs(clock.t - lastSimForOrbit) > 86_400 * 30) {
      lastOrbit = now;
      lastSimForOrbit = clock.t;
      for (const v of views.values()) {
        const parent = v.info.parent ? views.get(v.info.parent) : undefined;
        if (!parent || !v.orbitLine) continue;
        const mu = parent.info.gm_km3_s2 + v.info.gm_km3_s2;
        v.setOrbit(orbitPolyline(sub(v.position, parent.position), sub(v.velocity, parent.velocity), mu, ORBIT_POINTS));
      }
    }
    for (const v of views.values()) {
      if (!v.orbitLine) continue;
      const parent = views.get(v.info.parent!)!;
      relScene(parent.state, origin, v.orbitLine.position);
      // órbitas de luas só quando dá para distingui-las do planeta
      const orbitPx = (v.orbitLine.position.distanceTo(v.group.position) / camera.position.distanceTo(v.orbitLine.position)) * vh;
      // a órbita do corpo em foco some quando a câmera está perto dele (senão cruza o planeta)
      const closeUp = v.info.id === focusId && camera.position.length() < v.info.radius_km * 300;
      v.orbitLine.visible = toggles.orbits.checked && !closeUp && (v.info.kind !== "moon" || orbitPx > 30);
    }

    // asteroides: o C++ propaga ~128 mil órbitas de Kepler; a nuvem fica centrada no Sol
    const sunView = views.get("sun")!;
    if (asteroids) {
      asteroids.update(clock.t, now);
      relScene(sunView.state, origin, asteroids.points.position);
      if (now - lastPerf > 500) {
        lastPerf = now;
        $("asteroid-perf").textContent =
          `Kepler em C++/WASM: ${asteroids.count.toLocaleString("pt-BR")} órbitas em ${asteroids.lastMs.toFixed(1)} ms`;
      }
    }

    // fantasmas: onde o integrador C++ acha que cada corpo está
    if (ghost) {
      const on = toggles.ghosts.checked && ghost.ready;
      if (on) ghost.update(clock.t);
      catalog.bodies.forEach((b, i) => {
        const m = ghostMarkers.get(b.id)!;
        m.visible = on;
        if (on) relScene(ghost!.position(i), origin, m.position);
      });
    }

    // rótulos
    screen.clear();
    for (const v of views.values()) screen.set(v.info.id, project(v.group.position));
    for (const v of views.values()) {
      const p = screen.get(v.info.id);
      let show = toggles.labels.checked && p !== null;
      if (show && v.info.kind === "moon") {
        const pp = screen.get(v.info.parent!);
        if (pp && p && Math.hypot(p[0] - pp[0], p[1] - pp[1]) < 30) show = false;
      }
      v.label.style.display = show ? "block" : "none";
      if (show && p) {
        const rPx = (v.displayRadius / camera.position.distanceTo(v.group.position)) * vh * 0.9;
        v.label.style.transform = `translate(${p[0] + Math.max(6, rPx * 0.75)}px, ${p[1] - Math.max(6, rPx * 0.75) - 8}px)`;
      }
    }
    if (asteroids) {
      const sunPos = sunView.position;
      for (const a of asteroids.labels) {
        let p: [number, number] | null = null;
        if (toggles.labels.checked && asteroids.isIndexVisible(a.index)) {
          const h = asteroids.eclipticPosition(a.index);
          p = project(relScene([sunPos[0] + h[0], sunPos[1] + h[1], sunPos[2] + h[2]], origin, tmp));
        }
        a.el.style.display = p ? "block" : "none";
        if (p) a.el.style.transform = `translate(${p[0] + 4}px, ${p[1] - 14}px)`;
      }
    }

    renderer.clear();
    if (sky) {
      sky.points.visible = toggles.stars.checked;
      sky.follow(camera);
      renderer.render(sky.scene, camera);
      for (const s of sky.labels) {
        const p = toggles.starNames.checked && toggles.stars.checked ? project(tmp.copy(s.dir).multiplyScalar(1e10).add(camera.position)) : null;
        s.el.style.display = p ? "block" : "none";
        if (p) s.el.style.transform = `translate(${p[0] + 5}px, ${p[1] - 5}px)`;
      }
    }
    renderer.clearDepth();
    renderer.render(scene, camera);

    const date = new Date(clock.t * 1000);
    $("date-utc").textContent = `${utcFmt.format(date)} UTC`;
    $("date-local").textContent = `${localFmt.format(date)}${cache.loading ? " · carregando…" : ""}`;
    renderInfo();
  }
  requestAnimationFrame(frame);
}

main();
