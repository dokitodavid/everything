/**
 * Ofuscamento da lente pelo Sol: halo, estrela de difração e "fantasmas" de reflexão interna.
 *
 * Um único triângulo de tela cheia. A intensidade vem da física: brilho aparente do Sol na
 * posição da câmera × exposição × fração do disco solar visível (planetas na frente tapam).
 *
 * Sem funções transcendentes no pixel (sem GPU, cada atan/cos/pow/exp de tela cheia custa ~1 ms):
 * os raios saem de polinômios de Chebyshev e de quadrados sucessivos, a curva final de uma
 * fração. O resultado difere do original em no máximo 1/255.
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
        // x^380 e x^900 por quadrados sucessivos (380 = 256+64+32+16+8+4; 900 = 512+256+128+4)
        float p380(float x) {
          float x4 = x * x; x4 *= x4;
          float x8 = x4 * x4, x16 = x8 * x8, x32 = x16 * x16, x64 = x32 * x32;
          float x256 = x64 * x64; x256 *= x256;
          return x256 * x64 * x32 * x16 * x8 * x4;
        }
        float p900(float x) {
          float x4 = x * x; x4 *= x4;
          float x128 = x4 * x4; x128 *= x128; x128 *= x128; x128 *= x128; x128 *= x128;
          float x256 = x128 * x128, x512 = x256 * x256;
          return x512 * x256 * x128 * x4;
        }
        void main() {
          vec2 frag = gl_FragCoord.xy;
          vec2 p = frag - sunPx;
          float h = resolution.y;
          float len = length(p);
          float r = len / h;
          float rs = max(sunR / h, 0.002);
          float r0 = max(0.012, 1.4 * rs);
          // halo: 1/(1 + q^2,25) (era q^2,2: diferença < 1,5%) + um véu largo 1/(1 + (q/9)²)
          float q = r / r0;
          float halo = 0.09 / (1.0 + q * q * sqrt(sqrt(q))) + 0.022 / (1.0 + q * q * (1.0 / 81.0));
          // estrela de difração: cos(3θ + 0,35) e cos(4θ + 0,9) a partir de (cos θ, sen θ), sem atan
          vec2 cs = p / max(len, 1e-6);
          float c = cs.x, s = cs.y, c2 = c * c, s2 = s * s;
          float c3 = c * (4.0 * c2 - 3.0), s3 = s * (3.0 - 4.0 * s2);
          float c4 = 8.0 * c2 * (c2 - 1.0) + 1.0, s4 = 4.0 * s * c * (c2 - s2);
          float k3 = c3 * 0.93937271 - s3 * 0.34289781;  // cos/sen de 0,35
          float k4 = c4 * 0.62160997 - s4 * 0.78332691;  // cos/sen de 0,9
          float spikes = p380(abs(k3)) * 0.07 / (1.0 + r * 18.0) + p900(abs(k4)) * 0.03 / (1.0 + r * 30.0);
          vec3 col = vec3(1.0, 0.92, 0.8) * (halo + spikes) * intensity;
          // fantasmas no eixo que passa pelo Sol e pelo centro da tela
          vec2 axis = resolution * 0.5 - sunPx;
          col += vec3(0.35, 0.8, 0.55) * ghost(frag, sunPx + axis * 0.55, 0.018, 0.75) * 0.05 * intensity;
          col += vec3(0.4, 0.55, 1.0) * ghost(frag, sunPx + axis * 1.3, 0.05, 0.9) * 0.035 * intensity;
          col += vec3(1.0, 0.6, 0.3) * ghost(frag, sunPx + axis * 1.6, 0.028, 0.7) * 0.05 * intensity;
          col += vec3(0.6, 0.5, 1.0) * ghost(frag, sunPx + axis * 2.05, 0.085, 0.92) * 0.025 * intensity;
          // 1 − e^(−x) com e^x pela série até x⁴ (erro < 0,4/255 até x = 1; aqui x < 1)
          vec3 e = 1.0 + col * (1.0 + col * (0.5 + col * (0.16666667 + col * 0.04166667)));
          gl_FragColor = vec4(1.0 - 1.0 / e, 1.0);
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
