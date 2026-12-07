/**
 * Nuvem de asteroides reais (JPL SBDB), propagada direto na GPU.
 *
 * Cada vértice carrega a sua órbita de Kepler (base perifocal já multiplicada pelos semieixos)
 * e o shader resolve a equação de Kepler, ~128 mil vezes por quadro, sem custo para a CPU e
 * sem enviar posições pela memória. A anomalia média de referência é atualizada em float64 na
 * CPU de tempos em tempos ("rebase"), para o float32 da GPU nunca perder precisão.
 */
import * as THREE from "three";
import type { AsteroidData } from "../api";
import { ORBIT_RESOLUTION } from "./bodyView";

/**
 * Grupos de exibição. A seleção do catálogo é "H < 15 + todos os NEOs": os ~38 mil NEOs são quase
 * todos pequenos (centenas de metros), então entram mais finos e translúcidos que o cinturão
 * (só corpos de quilômetros) — senão viram uma mancha que esconde o resto.
 */
export const GROUPS = [
  { id: "neo", label: "Próximos da Terra (NEOs)", color: "#ff9a55", alpha: 0.3, size: 1.25, codes: ["IEO", "ATE", "APO", "AMO"] },
  { id: "belt", label: "Cinturão principal", color: "#9fb0c8", alpha: 0.55, size: 1.5, codes: ["MCA", "IMB", "MBA", "OMB", "AST"] },
  { id: "trojan", label: "Troianos de Júpiter", color: "#86d892", alpha: 0.75, size: 1.6, codes: ["TJN"] },
  { id: "outer", label: "Centauros e transnetunianos", color: "#b99aff", alpha: 0.9, size: 1.9, codes: ["CEN", "TNO"] },
] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

const MAX_CLASSES = 16;
/** Modo leve: desenha 1 em cada LITE_STRIDE (mais todos os que têm nome). */
const LITE_STRIDE = 4;
const TAU = Math.PI * 2;
const DAY = 86_400;
const YEAR = 365.25 * DAY;

export interface AsteroidLabel {
  index: number;
  name: string;
  el: HTMLDivElement;
}

interface Orbit {
  a: number;
  e: number;
  n: number; // rad/s
  m0: number; // anomalia média na época (rad)
  P: [number, number, number];
  Q: [number, number, number];
}

function perifocal(i: number, raan: number, argp: number): { P: [number, number, number]; Q: [number, number, number] } {
  const cO = Math.cos(raan), sO = Math.sin(raan);
  const cw = Math.cos(argp), sw = Math.sin(argp);
  const ci = Math.cos(i), si = Math.sin(i);
  return {
    P: [cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si],
    Q: [-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si],
  };
}

/** Kepler em float64 (para os rótulos): mesmo método do shader, com mais iterações. */
function solveKepler(M: number, e: number): number {
  M = ((M % TAU) + TAU) % TAU;
  let E = M + 0.85 * e * Math.sign(Math.sin(M) || 1);
  for (let k = 0; k < 12; k++) {
    const f = E - e * Math.sin(E) - M;
    E -= f / (1 - e * Math.cos(E));
    if (Math.abs(f) < 1e-13) break;
  }
  return E;
}

export class AsteroidCloud {
  /** Pontos com GPU; no modo leve, segmentos de 1 px (ver o construtor). */
  readonly object: THREE.Points | THREE.LineSegments;
  readonly labels: AsteroidLabel[] = [];
  readonly count: number;
  readonly drawn: number; // quantos vão para a tela (no modo leve, uma amostra)
  private readonly visible: Float32Array;
  private readonly groupOfClass: number[];
  // por asteroide desenhado (no modo leve, só os da amostra)
  private readonly n: Float64Array; // movimento médio (rad/s)
  private readonly m0Epoch: Float64Array; // anomalia média na época do catálogo
  private readonly m0Attr: THREE.BufferAttribute;
  private readonly verts: number; // vértices por asteroide: 1 (ponto) ou 2 (segmento)
  private readonly uniforms: {
    dt: THREE.IUniform<number>;
    colors: THREE.IUniform<THREE.Vector4[]>;
    sizes: THREE.IUniform<number[]>;
    visible: THREE.IUniform<number[]>;
    pixelRatio: THREE.IUniform<number>;
    opacity: THREE.IUniform<number>;
    resolution: THREE.IUniform<THREE.Vector2>;
  };
  private readonly labelOrbits: Orbit[];
  private base = NaN; // instante (unix s) da anomalia de referência enviada à GPU
  rebaseCount = 0;

  /**
   * lite: sem GPU de verdade (WARP, SwiftShader), o ANGLE emula cada ponto (~0,15 µs mesmo com 1 px;
   * e sem gl_PointSize o ponto nem aparece no Direct3D). Ali um segmento de 1 px pinta o mesmo
   * pixel por ~1/3 do custo: cada asteroide vira dois vértices iguais e o shader empurra o segundo
   * um pixel para a direita (sem instâncias, que no ANGLE com linhas custam ~0,4 ms cada). Mesmo
   * assim o catálogo inteiro pesaria: vai uma amostra uniforme (1 em 4) e todos os que têm nome,
   * um pouco mais fortes, para o cinturão ter o mesmo peso na imagem.
   */
  constructor(private readonly data: AsteroidData, gmSun: number, labelLayer: HTMLElement, readonly lite = false) {
    const count = (this.count = data.meta.count);
    const el = data.elements;
    let pick: number[] | null = null;
    if (lite) {
      const named = new Set(data.meta.named.map((nm) => nm.index));
      pick = [];
      for (let k = 0; k < count; k++) if (k % LITE_STRIDE === 0 || named.has(k)) pick.push(k);
    }
    const m = (this.drawn = pick ? pick.length : count);
    const rep = (this.verts = lite ? 2 : 1);
    const pa = new Float32Array(m * rep * 3);
    const qb = new Float32Array(m * rep * 3);
    const em = new Float32Array(m * rep * 2); // e, n·1e7 (escala para o float32 do atributo não importar)
    const cls = new Float32Array(m * rep);
    this.n = new Float64Array(m);
    this.m0Epoch = new Float64Array(m);
    for (let s = 0; s < m; s++) {
      const k = pick ? pick[s] : s;
      const a = el[k * 6], e = el[k * 6 + 1];
      const { P, Q } = perifocal(el[k * 6 + 2], el[k * 6 + 3], el[k * 6 + 4]);
      const b = a * Math.sqrt(Math.max(0, 1 - e * e));
      const nk = Math.sqrt(gmSun / (a * a * a));
      this.n[s] = nk;
      this.m0Epoch[s] = el[k * 6 + 5];
      for (let v = s * rep; v < (s + 1) * rep; v++) {
        pa[v * 3] = P[0] * a;
        pa[v * 3 + 1] = P[1] * a;
        pa[v * 3 + 2] = P[2] * a;
        qb[v * 3] = Q[0] * b;
        qb[v * 3 + 1] = Q[1] * b;
        qb[v * 3 + 2] = Q[2] * b;
        em[v * 2] = e;
        em[v * 2 + 1] = nk * 1e7;
        cls[v] = data.classes[k];
      }
    }

    // classe SBDB -> grupo de exibição
    this.groupOfClass = data.meta.classes.map((c) => GROUPS.findIndex((g) => (g.codes as readonly string[]).includes(c.code)));
    this.visible = new Float32Array(MAX_CLASSES).fill(1);
    // o shader escreve direto na tela (sem conversão de cor): passa a cor já em sRGB
    const style = (k: number) => GROUPS[Math.max(0, this.groupOfClass[k] ?? 0)];
    const rgb = { r: 0, g: 0, b: 0 };
    const colors = Array.from({ length: MAX_CLASSES }, (_, k) => {
      new THREE.Color(style(k).color).getRGB(rgb, THREE.SRGBColorSpace);
      return new THREE.Vector4(rgb.r, rgb.g, rgb.b, style(k).alpha);
    });
    const sizes = Array.from({ length: MAX_CLASSES }, (_, k) => style(k).size);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pa, 3)); // = P·a (só para o three.js ter "position")
    geom.setAttribute("qb", new THREE.BufferAttribute(qb, 3));
    geom.setAttribute("em", new THREE.BufferAttribute(em, 2));
    this.m0Attr = new THREE.BufferAttribute(new Float32Array(m * rep), 1);
    this.m0Attr.setUsage(THREE.DynamicDrawUsage);
    geom.setAttribute("m0", this.m0Attr);
    geom.setAttribute("cls", new THREE.BufferAttribute(cls, 1));
    if (lite) {
      const end = new Float32Array(m * 2); // 0 no primeiro vértice do segmento, 1 no segundo
      for (let s = 0; s < m; s++) end[s * 2 + 1] = 1;
      geom.setAttribute("end", new THREE.BufferAttribute(end, 1));
    }

    this.uniforms = {
      dt: { value: 0 },
      colors: { value: colors },
      sizes: { value: sizes },
      visible: { value: Array.from(this.visible) },
      pixelRatio: { value: 1 },
      opacity: { value: 1 },
      resolution: ORBIT_RESOLUTION, // tamanho do buffer de desenho, em px
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      defines: lite ? { LITE: "" } : {},
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        attribute vec3 qb;
        attribute vec2 em;
        attribute float m0;
        attribute float cls;
        uniform float dt;
        uniform vec4 colors[${MAX_CLASSES}];
        uniform float sizes[${MAX_CLASSES}];
        uniform float visible[${MAX_CLASSES}];
        uniform float pixelRatio;
        varying vec4 vColor;
        #ifdef LITE
          attribute float end;
          uniform vec2 resolution;
        #endif
        void main() {
          int k = int(cls + 0.5);
          if (visible[k] < 0.5) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);  // fora da tela: descartado
            #ifndef LITE
              gl_PointSize = 0.0;  // no Direct3D, sem ele o ponto fica com tamanho indefinido
            #endif
            return;
          }
          float e = em.x;
          float M = mod(m0 + em.y * 1e-7 * dt, 6.2831853);
          // Kepler: chute de Danby + Newton
          float E = M + 0.85 * e * sign(sin(M) + 1e-9);
          for (int i = 0; i < 6; i++) {
            E -= (E - e * sin(E) - M) / (1.0 - e * cos(E));
          }
          vec3 ecl = position * (cos(E) - e) + qb * sin(E);   // km, eclíptico, heliocêntrico
          vec3 p = vec3(ecl.x, ecl.z, -ecl.y);                  // eclíptico -> cena
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          vColor = colors[k];
          #ifdef LITE
            gl_Position.x += end * 2.0 / resolution.x * gl_Position.w;  // segmento de 1 px
          #else
            gl_PointSize = sizes[k] * pixelRatio;
          #endif
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        uniform float opacity;
        varying vec4 vColor;
        void main() {
          #include <logdepthbuf_fragment>
          #ifdef LITE
            float a = 1.6;  // compensa a amostra (1 em 4) e o pixel único
          #else
            float a = smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5));
          #endif
          gl_FragColor = vec4(vColor.rgb, min(1.0, a * vColor.a * opacity));
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.object = lite ? new THREE.LineSegments(geom, mat) : new THREE.Points(geom, mat);
    this.object.frustumCulled = false;

    this.labelOrbits = [];
    for (const nm of data.meta.named) {
      const k = nm.index;
      const { P, Q } = perifocal(el[k * 6 + 2], el[k * 6 + 3], el[k * 6 + 4]);
      const a = el[k * 6];
      this.labelOrbits.push({ a, e: el[k * 6 + 1], n: Math.sqrt(gmSun / (a * a * a)), m0: el[k * 6 + 5], P, Q });
      const div = document.createElement("div");
      div.className = "label label-asteroid";
      div.textContent = nm.name;
      div.title = `${nm.name} — ${data.meta.classes.find((c) => c.code === nm.class)?.label ?? nm.class}` +
        (nm.diameter_km ? `, ~${Math.round(nm.diameter_km)} km` : "") + `, H = ${nm.H}`;
      labelLayer.appendChild(div);
      this.labels.push({ index: k, name: nm.name, el: div });
    }
  }

  setGroupVisible(group: GroupId, on: boolean): void {
    const g = GROUPS.findIndex((x) => x.id === group);
    this.groupOfClass.forEach((gi, k) => {
      if (gi === g) this.visible[k] = on ? 1 : 0;
    });
    this.uniforms.visible.value = Array.from(this.visible);
  }

  isIndexVisible(index: number): boolean {
    return this.visible[this.data.classes[index]] > 0.5;
  }

  /**
   * Só um uniform por quadro. A anomalia de referência é refeita quando o intervalo até ela
   * passa de alguns segundos de reprodução (mín. 30 dias, máx. 5 anos): assim o float32 do
   * shader multiplica sempre um dt pequeno.
   */
  update(t: number, rate: number, pixelRatio: number, opacity = 1): void {
    const window = Math.min(5 * YEAR, Math.max(30 * DAY, Math.abs(rate) * 2));
    if (!(Math.abs(t - this.base) < window)) this.rebase(t);
    this.uniforms.dt.value = t - this.base;
    this.uniforms.pixelRatio.value = pixelRatio;
    this.uniforms.opacity.value = opacity;
    this.object.visible = opacity > 0.01;
  }

  private rebase(t: number): void {
    const arr = this.m0Attr.array as Float32Array;
    const dt = t - this.data.meta.epoch_unix;
    const rep = this.verts;
    for (let s = 0; s < this.drawn; s++) {
      let m = (this.m0Epoch[s] + this.n[s] * dt) % TAU;
      if (m < 0) m += TAU;
      for (let v = s * rep; v < (s + 1) * rep; v++) arr[v] = m;
    }
    this.m0Attr.needsUpdate = true;
    this.base = t;
    this.rebaseCount++;
  }

  /** Posição heliocêntrica (km, eclíptico) de um asteroide rotulado, em float64. */
  labelPosition(i: number, t: number): [number, number, number] {
    const o = this.labelOrbits[i];
    const E = solveKepler(o.m0 + o.n * (t - this.data.meta.epoch_unix), o.e);
    const x = o.a * (Math.cos(E) - o.e);
    const y = o.a * Math.sqrt(1 - o.e * o.e) * Math.sin(E);
    return [o.P[0] * x + o.Q[0] * y, o.P[1] * x + o.Q[1] * y, o.P[2] * x + o.Q[2] * y];
  }
}
