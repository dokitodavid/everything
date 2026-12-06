/**
 * Ofuscamento da lente pelo Sol: halo, estrela de difração e "fantasmas" de reflexão interna.
 *
 * Um único triângulo de tela cheia. A intensidade vem da física: brilho aparente do Sol na
 * posição da câmera × exposição × fração do disco solar visível (planetas na frente tapam).
 */
import * as THREE from "three";

export class Glare {
  readonly mesh: THREE.Mesh;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly u: {
    sunPx: THREE.IUniform<THREE.Vector2>;
    resolution: THREE.IUniform<THREE.Vector2>;
    intensity: THREE.IUniform<number>;
    sunR: THREE.IUniform<number>;
  };

  constructor() {
    this.u = {
      sunPx: { value: new THREE.Vector2() },
      resolution: { value: new THREE.Vector2(1, 1) },
      intensity: { value: 0 },
      sunR: { value: 1 },
    };
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `
        void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec2 sunPx;
        uniform vec2 resolution;
        uniform float intensity;
        uniform float sunR;
        float ghost(vec2 frag, vec2 pos, float size, float soft) {
          float d = length(frag - pos) / resolution.y;
          return smoothstep(size, size * soft, d) * (0.6 + 0.4 * smoothstep(size * 0.2, size, d));
        }
        void main() {
          vec2 frag = gl_FragCoord.xy;
          vec2 p = frag - sunPx;
          float h = resolution.y;
          float r = length(p) / h;
          float rs = max(sunR / h, 0.002);
          float r0 = max(0.012, 1.4 * rs);
          float halo = 0.09 / (1.0 + pow(r / r0, 2.2)) + 0.022 / (1.0 + pow(r / (r0 * 9.0), 2.0));
          float ang = atan(p.y, p.x);
          float spikes = pow(abs(cos(ang * 3.0 + 0.35)), 380.0) * 0.07 / (1.0 + r * 18.0)
                       + pow(abs(cos(ang * 4.0 + 0.9)), 900.0) * 0.03 / (1.0 + r * 30.0);
          vec3 col = vec3(1.0, 0.92, 0.8) * (halo + spikes) * intensity;
          // fantasmas no eixo que passa pelo Sol e pelo centro da tela
          vec2 axis = resolution * 0.5 - sunPx;
          col += vec3(0.35, 0.8, 0.55) * ghost(frag, sunPx + axis * 0.55, 0.018, 0.75) * 0.05 * intensity;
          col += vec3(0.4, 0.55, 1.0) * ghost(frag, sunPx + axis * 1.3, 0.05, 0.9) * 0.035 * intensity;
          col += vec3(1.0, 0.6, 0.3) * ghost(frag, sunPx + axis * 1.6, 0.028, 0.7) * 0.05 * intensity;
          col += vec3(0.6, 0.5, 1.0) * ghost(frag, sunPx + axis * 2.05, 0.085, 0.92) * 0.025 * intensity;
          gl_FragColor = vec4(1.0 - exp(-col), 1.0);
        }`,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geom, mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** sunPx em pixels do buffer (origem embaixo à esquerda), como gl_FragCoord. */
  update(sunPx: THREE.Vector2, sunRadiusPx: number, intensity: number, width: number, height: number): void {
    this.u.sunPx.value.copy(sunPx);
    this.u.sunR.value = sunRadiusPx;
    this.u.intensity.value = intensity;
    this.u.resolution.value.set(width, height);
    this.mesh.visible = intensity > 0.003;
  }

  get intensity(): number {
    return this.u.intensity.value;
  }
}
