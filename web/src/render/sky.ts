/**
 * Céu de fundo com estrelas reais (Hipparcos, magnitude ≤ 6,5).
 *
 * As estrelas ficam "no infinito": a esfera acompanha a câmera, então só a
 * direção importa. Cor a partir do índice B−V → temperatura → cor de corpo negro.
 */
import * as THREE from "three";
import type { StarCatalog } from "../api";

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

export interface StarLabel {
  dir: THREE.Vector3;
  el: HTMLDivElement;
}

export class Sky {
  readonly scene = new THREE.Scene();
  readonly points: THREE.Points;
  readonly labels: StarLabel[] = [];

  constructor(cat: StarCatalog, labelLayer: HTMLElement) {
    const n = cat.count;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const alpha = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // eclíptico → cena: (x, y, z) → (x, z, −y)
      pos[i * 3] = cat.x[i] * SKY_RADIUS;
      pos[i * 3 + 1] = cat.z[i] * SKY_RADIUS;
      pos[i * 3 + 2] = -cat.y[i] * SKY_RADIUS;
      const [r, g, b] = kelvinToRgb(bvToKelvin(cat.bv[i]));
      const sat = 0.65; // o olho vê as estrelas menos saturadas
      col[i * 3] = 1 - sat * (1 - r);
      col[i * 3 + 1] = 1 - sat * (1 - g);
      col[i * 3 + 2] = 1 - sat * (1 - b);
      const L = Math.max(0, -0.4 * (cat.mag[i] - 6.5)); // log10 do brilho relativo ao limite
      size[i] = 1.6 + L * 1.7;
      alpha[i] = Math.min(1, 0.3 + L * 0.28);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geom.setAttribute("color", new THREE.BufferAttribute(col, 3));
    geom.setAttribute("size", new THREE.BufferAttribute(size, 1));
    geom.setAttribute("alpha", new THREE.BufferAttribute(alpha, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: { pixelRatio: { value: window.devicePixelRatio } },
      vertexShader: /* glsl */ `
        attribute float size;
        attribute float alpha;
        attribute vec3 color;
        uniform float pixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = color;
          vAlpha = alpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * pixelRatio;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.0, d);
          gl_FragColor = vec4(vColor, a * a * vAlpha);
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geom, mat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    for (const [hip, name] of Object.entries(cat.names)) {
      const i = cat.hip.indexOf(Number(hip));
      if (i < 0) continue;
      const el = document.createElement("div");
      el.className = "label label-star";
      el.textContent = name;
      labelLayer.appendChild(el);
      this.labels.push({ dir: new THREE.Vector3(cat.x[i], cat.z[i], -cat.y[i]), el });
    }
  }

  follow(camera: THREE.Camera): void {
    this.points.position.copy(camera.position);
  }
}
