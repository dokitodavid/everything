/**
 * Nuvem de asteroides reais (JPL SBDB), propagada pelo núcleo C++ em WebAssembly.
 *
 * Cada quadro: o C++ resolve a equação de Kepler para ~128 mil órbitas e devolve as
 * posições heliocêntricas; aqui elas viram pontos na GPU, centrados no Sol.
 */
import * as THREE from "three";
import type { AsteroidData } from "../api";
import type { AsteroidField, UniverseCore } from "../wasm/universe_core";

export const GROUPS = [
  { id: "neo", label: "Próximos da Terra (NEOs)", color: "#ff8a3d", codes: ["IEO", "ATE", "APO", "AMO"] },
  { id: "belt", label: "Cinturão principal", color: "#8fa3bf", codes: ["MCA", "IMB", "MBA", "OMB", "AST"] },
  { id: "trojan", label: "Troianos de Júpiter", color: "#7fd18b", codes: ["TJN"] },
  { id: "outer", label: "Centauros e transnetunianos", color: "#b48cff", codes: ["CEN", "TNO"] },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

const MAX_CLASSES = 16;

export interface AsteroidLabel {
  index: number;
  el: HTMLDivElement;
}

export class AsteroidCloud {
  readonly points: THREE.Points;
  readonly labels: AsteroidLabel[] = [];
  readonly count: number;
  private readonly field: AsteroidField;
  private readonly positions: Float32Array;
  private readonly attr: THREE.BufferAttribute;
  private readonly visible: Float32Array;
  private readonly groupOfClass: number[];
  private lastT = NaN;
  private lastRealMs = -Infinity;
  lastMs = 0; // tempo gasto pelo C++ no último quadro

  constructor(core: UniverseCore, private data: AsteroidData, gmSun: number, labelLayer: HTMLElement) {
    this.count = data.meta.count;
    this.field = new core.AsteroidField(this.count);
    this.field.elements().set(data.elements);
    this.field.prepare(gmSun);

    // classe SBDB -> grupo de exibição
    this.groupOfClass = data.meta.classes.map((c) => GROUPS.findIndex((g) => (g.codes as readonly string[]).includes(c.code)));
    const colors = new Float32Array(MAX_CLASSES * 3);
    this.visible = new Float32Array(MAX_CLASSES).fill(1);
    data.meta.classes.forEach((_, k) => {
      const c = new THREE.Color(GROUPS[Math.max(0, this.groupOfClass[k])].color);
      colors.set([c.r, c.g, c.b], k * 3);
    });

    this.positions = new Float32Array(this.count * 3);
    this.attr = new THREE.BufferAttribute(this.positions, 3);
    this.attr.setUsage(THREE.DynamicDrawUsage);
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", this.attr);
    geom.setAttribute("cls", new THREE.BufferAttribute(Float32Array.from(data.classes), 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        colors: { value: Array.from({ length: MAX_CLASSES }, (_, k) => new THREE.Vector3(colors[k * 3], colors[k * 3 + 1], colors[k * 3 + 2])) },
        visible: { value: Array.from(this.visible) },
        pixelRatio: { value: window.devicePixelRatio },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute float cls;
        uniform vec3 colors[${MAX_CLASSES}];
        uniform float visible[${MAX_CLASSES}];
        uniform float pixelRatio;
        varying vec3 vColor;
        varying float vVisible;
        void main() {
          int k = int(cls + 0.5);
          vColor = colors[k];
          vVisible = visible[k];
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = vVisible > 0.5 ? 1.7 * pixelRatio : 0.0;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        varying vec3 vColor;
        varying float vVisible;
        void main() {
          #include <logdepthbuf_fragment>
          if (vVisible < 0.5) discard;
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.15, length(d));
          gl_FragColor = vec4(vColor, a * 0.8);
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
    // as posições chegam em coordenadas eclípticas; (x,y,z) -> (x,z,−y) é uma rotação de −90° em X
    this.points.rotation.x = -Math.PI / 2;

    for (const n of data.meta.named) {
      const el = document.createElement("div");
      el.className = "label label-asteroid";
      el.textContent = n.name;
      el.title = `${n.name} — ${data.meta.classes.find((c) => c.code === n.class)?.label ?? n.class}` +
        (n.diameter_km ? `, ~${Math.round(n.diameter_km)} km` : "") + `, H = ${n.H}`;
      labelLayer.appendChild(el);
      this.labels.push({ index: n.index, el });
    }
  }

  setGroupVisible(group: GroupId, on: boolean): void {
    const g = GROUPS.findIndex((x) => x.id === group);
    this.groupOfClass.forEach((gi, k) => {
      if (gi === g) this.visible[k] = on ? 1 : 0;
    });
    (this.points.material as THREE.ShaderMaterial).uniforms.visible.value = Array.from(this.visible);
  }

  isIndexVisible(index: number): boolean {
    return this.visible[this.data.classes[index]] > 0.5;
  }

  /**
   * Propaga todas as órbitas até o instante t (unix s). Em tempo real um asteroide anda
   * poucos km por quadro; só recalcula quando o tempo simulado avançou o bastante
   * (1 min) ou depois de 1 s real.
   */
  update(t: number, nowMs: number): void {
    const sinceMs = nowMs - this.lastRealMs;
    if (Math.abs(t - this.lastT) < 60 && sinceMs < 1000) return;
    // Orçamento adaptativo: o C++ não ocupa mais de ~1/3 do tempo real. Se o último
    // cálculo levou 8 ms, o próximo espera 24 ms (≈ 40 Hz), deixando o quadro para o render.
    if (sinceMs < 3 * this.lastMs) return;
    this.lastT = t;
    this.lastRealMs = nowMs;
    const t0 = performance.now();
    const view = this.field.propagate(t - this.data.meta.epoch_unix);
    this.positions.set(view);
    this.lastMs = performance.now() - t0;
    this.attr.needsUpdate = true;
  }

  /** Posição heliocêntrica atual (km, eclíptico) do asteroide `index`. */
  eclipticPosition(index: number): [number, number, number] {
    const p = this.positions;
    return [p[index * 3], p[index * 3 + 1], p[index * 3 + 2]];
  }
}
