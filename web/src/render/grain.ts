/**
 * Granulação de filme e vinheta: um triângulo de tela cheia que multiplica a imagem por
 * (1 + ruído) e escurece de leve os cantos, como uma lente de cinema.
 *
 * Não lê a cena (mistura "2·src·dst"), então custa um passe trivial. Além da textura de cinema,
 * faz o papel de dithering: some o "degrau" dos degradês escuros (Via Láctea, halos, atmosferas)
 * num framebuffer de 8 bits. O ruído é mais forte nos tons médios, como no filme.
 */
import * as THREE from "three";

export class Grain {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly u = {
    time: { value: 0 },
    amount: { value: 0.035 },
    vignette: { value: 0.15 },
    resolution: { value: new THREE.Vector2(1, 1) },
  };

  constructor() {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u,
      vertexShader: /* glsl */ `
        void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float time;
        uniform float amount;
        uniform float vignette;
        uniform vec2 resolution;
        // hash sem padrão visível (Dave Hoskins), dois sorteios somados ≈ distribuição triangular
        float hash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.zyx + 31.32);
          return fract((p.x + p.y) * p.z);
        }
        void main() {
          vec3 q = vec3(gl_FragCoord.xy, floor(time * 24.0));  // 24 quadros por segundo, como o filme
          float n = hash(q) + hash(q + 17.0) - 1.0;
          // vinheta redonda (corrigida pelo formato da tela): só os cantos escurecem
          vec2 c = gl_FragCoord.xy / resolution - 0.5;
          c.x *= resolution.x / resolution.y;
          float vig = 1.0 - vignette * smoothstep(0.35, 0.95, length(c));
          // 2·src·dst: src = 0,5 deixa a imagem igual; 0,5·(1 + n·a) multiplica por (1 + n·a)
          gl_FragColor = vec4(vec3(0.5 * (1.0 + n * amount) * vig), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.SrcColorFactor,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  update(timeSeconds: number, amount: number, vignette: number, width: number, height: number): void {
    this.u.time.value = timeSeconds;
    this.u.amount.value = amount;
    this.u.vignette.value = vignette;
    this.u.resolution.value.set(width, height);
  }
}
