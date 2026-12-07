/**
 * Céu de fundo real.
 *
 * - Via Láctea: o mapa de cor do céu do Gaia EDR3 (1,8 bilhão de estrelas), reprojetado no
 *   servidor para o eclíptico J2000, sem as estrelas pontuais (só o brilho difuso).
 * - Estrelas: Hipparcos até magnitude 7,5 (~25 mil), com o movimento próprio até 2026, cor pelo
 *   índice B−V (temperatura → corpo negro) e tamanho/brilho pelo fluxo.
 *
 * Tudo "no infinito": só a direção importa. O Sol ofusca o céu perto dele.
 */
import * as THREE from "three";
import type { StarField } from "../api";

const SKY_RADIUS = 1e10; // km — dentro do plano distante da câmera

/** Temperatura efetiva a partir de B−V (Ballesteros 2012). */
export function bvToKelvin(bv: number): number {
  return 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
}

/** Cor aproximada de corpo negro (ajuste de Tanner Helland), em [0,1]. */
export function kelvinToRgb(k: number): [number, number, number] {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (x: number) => Math.max(0, Math.min(255, x)) / 255;
  return [c(r), c(g), c(b)];
}

/**
 * Esfera de céu em torno da câmera com as coordenadas do mapa (equiretangular, eclíptico) nos
 * vértices: o pixel só lê a textura. Antes, cada pixel refazia o raio e chamava atan/asin
 * (8 ms por quadro sem GPU) e o salto de longitude em ±180° desregulava o mipmap numa linha.
 */
function skySphere(lonSegs = 128, latSegs = 64): THREE.BufferGeometry {
  const pos = new Float32Array((lonSegs + 1) * (latSegs + 1) * 3);
  const uv = new Float32Array((lonSegs + 1) * (latSegs + 1) * 2);
  let k = 0;
  for (let j = 0; j <= latSegs; j++) {
    const v = j / latSegs, lat = (v - 0.5) * Math.PI;
    for (let i = 0; i <= lonSegs; i++, k++) {
      const u = i / lonSegs, lon = (u - 0.5) * 2 * Math.PI;
      // eclíptico (cos b cos l, cos b sen l, sen b) → cena (x, z, −y)
      pos[k * 3] = Math.cos(lat) * Math.cos(lon);
      pos[k * 3 + 1] = Math.sin(lat);
      pos[k * 3 + 2] = -Math.cos(lat) * Math.sin(lon);
      uv[k * 2] = u;
      uv[k * 2 + 1] = v;
    }
  }
  const index: number[] = [];
  for (let j = 0; j < latSegs; j++) {
    for (let i = 0; i < lonSegs; i++) {
      const a = j * (lonSegs + 1) + i, b = a + lonSegs + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

export interface StarLabel {
  dir: THREE.Vector3;
  el: HTMLDivElement;
}

const GLARE = /* glsl */ `
  uniform vec2 sunPx;
  uniform vec2 resolution;
  uniform float glare;
  float glareDim(vec2 px) {
    float r = length(px - sunPx) / resolution.y;
    return 1.0 - min(0.97, glare * 1.6 / (1.0 + r * r * 204.08)); // 1/0,07²
  }
`;

export class Sky {
  readonly scene = new THREE.Scene();
  readonly labels: StarLabel[] = [];
  private stars: THREE.Points | null = null;
  private milky: THREE.Mesh | null = null;
  private readonly shared = {
    sunPx: { value: new THREE.Vector2(-1e6, -1e6) },
    resolution: { value: new THREE.Vector2(1, 1) },
    glare: { value: 0 },
  };
  private readonly starGain = { value: 1 };
  private readonly milkyGain = { value: 1 };
  private milkyPower = false; // mapa em x^(1/2,4): o ganho entra na mesma potência
  private readonly pixelRatio = { value: 1 };

  constructor(private readonly labelLayer: HTMLElement) {}

  /**
   * encoding "power1/2.4": a curva de tons já vem aplicada no mapa, guardado como x^(1/2,4); o pixel
   * chega ao sRGB com uma multiplicação e uma soma (sem GPU, a curva e a conversão de cor custavam
   * 3,3 ms por quadro). Outro valor (mapa antigo, em raiz quadrada) refaz a curva aqui.
   */
  setMilkyWay(map: THREE.Texture, encoding = ""): void {
    this.milkyPower = encoding.startsWith("power1/2.4");
    const mat = new THREE.ShaderMaterial({
      defines: this.milkyPower ? {} : { LEGACY_SQRT: "" },
      uniforms: {
        map: { value: map },
        gain: this.milkyGain,
        ...this.shared,
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          // só a rotação da câmera: o céu está no infinito
          gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
        }`,
      fragmentShader: /* glsl */ `
        ${GLARE}
        uniform sampler2D map;
        uniform float gain;
        varying vec2 vUv;
        void main() {
          #ifdef LEGACY_SQRT
            vec3 c = texture2D(map, vUv).rgb;
            c *= c;
            float Y = dot(c, vec3(0.2126, 0.7152, 0.0722));
            float Yc = pow(max(Y - 0.04, 0.0) / 0.96, 1.8);
            c = mix(vec3(Y), c, 0.8) * (Yc / max(Y, 1e-4));
            gl_FragColor = vec4(c * gain * glareDim(gl_FragCoord.xy), 1.0);
            #include <colorspace_fragment>
          #else
            // sRGB = 1,055·x^(1/2,4) − 0,055, com x^(1/2,4) = mapa × ganho^(1/2,4): exato fora do
            // trecho linear junto do preto (< 10/255), que fica um pouco mais escuro. √ basta para o ofuscamento
            float k = gain * sqrt(glareDim(gl_FragCoord.xy));
            gl_FragColor = vec4(max(1.055 * k * texture2D(map, vUv).rgb - 0.055, 0.0), 1.0);
          #endif
        }`,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    this.milky = new THREE.Mesh(skySphere(), mat);
    this.milky.frustumCulled = false;
    this.milky.renderOrder = -2;
    this.scene.add(this.milky);
  }

  setStars(field: StarField): void {
    const n = field.count;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const flux = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = field.dir[i * 3], y = field.dir[i * 3 + 1], z = field.dir[i * 3 + 2];
      pos[i * 3] = x * SKY_RADIUS; // eclíptico → cena: (x, y, z) → (x, z, −y)
      pos[i * 3 + 1] = z * SKY_RADIUS;
      pos[i * 3 + 2] = -y * SKY_RADIUS;
      const [r, g, b] = kelvinToRgb(bvToKelvin(field.bv[i]));
      const sat = 0.7; // o olho (e a câmera) vê as estrelas menos saturadas
      col[i * 3] = 1 - sat * (1 - r);
      col[i * 3 + 1] = 1 - sat * (1 - g);
      col[i * 3 + 2] = 1 - sat * (1 - b);
      flux[i] = Math.pow(10, -0.4 * (field.mag[i] - 6.0));
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geom.setAttribute("flux", new THREE.BufferAttribute(flux, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { gain: this.starGain, pixelRatio: this.pixelRatio, ...this.shared },
      vertexShader: /* glsl */ `
        ${GLARE}
        attribute float flux;
        attribute vec3 color;
        uniform float gain;
        uniform float pixelRatio;
        varying vec3 vColor;
        varying float vBright;
        void main() {
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          float l = log2(1.0 + flux * gain);
          vec2 px = (gl_Position.xy / gl_Position.w * 0.5 + 0.5) * resolution;
          vBright = clamp(0.16 + 0.3 * l, 0.0, 1.25) * glareDim(px);
          vColor = color;
          gl_PointSize = clamp(1.25 + 1.05 * l, 1.25, 10.0) * pixelRatio;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vBright;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r2 = dot(d, d) * 4.0;
          float a = exp(-r2 * 5.5) + 0.12 * exp(-r2 * 1.4);
          gl_FragColor = vec4(vColor * vBright * a, 1.0);
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.stars = new THREE.Points(geom, mat);
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);

    for (const [i, name] of field.names) {
      const el = document.createElement("div");
      el.className = "label label-star";
      el.textContent = name;
      this.labelLayer.appendChild(el);
      this.labels.push({
        dir: new THREE.Vector3(field.dir[i * 3], field.dir[i * 3 + 2], -field.dir[i * 3 + 1]),
        el,
      });
    }
  }

  /**
   * starGain/milkyGain: brilho do céu (a exposição da câmera muda pouco o céu, de propósito);
   * glare: intensidade do ofuscamento do Sol na tela, posição em pixels do buffer.
   */
  update(camera: THREE.PerspectiveCamera, o: {
    starGain: number; milkyGain: number; showStars: boolean; showMilky: boolean;
    sunPx: THREE.Vector2; glare: number; width: number; height: number; pixelRatio: number;
  }): void {
    this.starGain.value = o.starGain;
    this.milkyGain.value = this.milkyPower ? Math.pow(o.milkyGain, 1 / 2.4) : o.milkyGain;
    this.pixelRatio.value = o.pixelRatio;
    this.shared.sunPx.value.copy(o.sunPx);
    this.shared.glare.value = o.glare;
    this.shared.resolution.value.set(o.width, o.height);
    if (this.stars) {
      this.stars.visible = o.showStars;
      this.stars.position.copy(camera.position);
    }
    if (this.milky) this.milky.visible = o.showMilky;
  }

  get starDirectionsReady(): boolean {
    return this.stars !== null;
  }

  /** Raio usado para projetar rótulos de estrelas. */
  static readonly radius = SKY_RADIUS;
}
