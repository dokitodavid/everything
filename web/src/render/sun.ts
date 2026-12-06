/**
 * Fotosfera do Sol: emissão de corpo negro (~5772 K), escurecimento de limbo por canal
 * (a borda fica mais fria e avermelhada, como nas fotos) e granulação animada.
 *
 * Unidades: radiância no mesmo sistema dos planetas (superfície branca a 1 UA = 1),
 * logo o disco solar vale 1/(R☉/1 UA)² ≈ 46 200. A exposição da câmera cuida do resto.
 */
import * as THREE from "three";
import { NOISE } from "./glsl";

export const SUN_RADIANCE = 1 / (695_700 / 149_597_870.7) ** 2;

export interface SunUniforms {
  [k: string]: THREE.IUniform;
  time: THREE.IUniform<number>;
  radiance: THREE.IUniform<number>;
  camObj: THREE.IUniform<THREE.Vector3>;
  proxy: THREE.IUniform<number>;
}

export function createSunMaterial(): THREE.ShaderMaterial & { uniforms: SunUniforms } {
  const uniforms: SunUniforms = {
    time: { value: 0 },
    radiance: { value: SUN_RADIANCE },
    camObj: { value: new THREE.Vector3(0, 0, 10) },
    proxy: { value: 1.01 },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float proxy;
      varying vec3 vObj;
      void main() {
        vec3 p = position * proxy;  // envelope: a borda suave cabe dentro
        vObj = p;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${NOISE}
      uniform float time;
      uniform float radiance;
      uniform vec3 camObj;
      varying vec3 vObj;
      void main() {
        #include <logdepthbuf_fragment>
        // esfera exata: h = distância do raio de visão ao centro (raios solares)
        vec3 d = normalize(vObj - camObj);
        float B = dot(vObj, d);
        float h2 = max(dot(vObj, vObj) - B * B, 0.0);
        float h = sqrt(h2);
        float cover = clamp((1.0 - h) / max(fwidth(h), 1e-7) + 0.5, 0.0, 1.0);
        float mu = sqrt(max(1.0 - h2, 0.0));  // cosseno do ângulo de visada: o limbo sai de graça
        vec3 p = normalize(vObj + d * (-B - mu));
        // limbo: lei quadrática, coeficientes maiores no azul (Neckel & Labs 1994, aprox.)
        vec3 u1 = vec3(0.47, 0.60, 0.78);
        vec3 u2 = vec3(0.18, 0.14, 0.04);
        float om = 1.0 - mu;
        vec3 limb = 1.0 - u1 * om - u2 * om * om;
        float t = time;
        float gran = snoise(p * 260.0 + vec3(t * 0.021, -t * 0.017, t * 0.013)) * 0.6
                   + snoise(p * 610.0 + vec3(-t * 0.05, t * 0.04, 0.0)) * 0.4;
        float superg = snoise(p * 34.0 + vec3(0.0, t * 0.0021, 0.0));
        float fac = smoothstep(0.35, 0.05, mu) * max(snoise(p * 48.0 - vec3(t * 0.003)), 0.0);
        float b = 1.0 + 0.045 * gran + 0.025 * superg + 0.25 * fac;
        vec3 col = vec3(1.0, 0.93, 0.86) * radiance * limb * b;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        if (cover <= 0.0) discard;
        gl_FragColor *= cover;
      }`,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  }) as THREE.ShaderMaterial & { uniforms: SunUniforms };
}

export interface CoronaUniforms {
  [k: string]: THREE.IUniform;
  radiance: THREE.IUniform<number>;
  time: THREE.IUniform<number>;
  fade: THREE.IUniform<number>;
}

export const CORONA_EXTENT = 8; // raios solares do centro até a borda do quadro

/**
 * Coroa interna: um brilho que abraça o limbo e cai rápido (r⁻⁸), com raios ("streamers")
 * suaves. É um quadro sempre de frente para a câmera; o próprio disco do Sol o tapa por dentro.
 * Só aparece de perto: de longe quem faz esse papel é o ofuscamento da lente.
 */
export function createCorona(): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial & { uniforms: CoronaUniforms }> {
  const uniforms: CoronaUniforms = { radiance: { value: SUN_RADIANCE }, time: { value: 0 }, fade: { value: 0 } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${NOISE}
      uniform float radiance;
      uniform float time;
      uniform float fade;
      varying vec2 vUv;
      void main() {
        #include <logdepthbuf_fragment>
        float r = length(vUv) * ${CORONA_EXTENT.toFixed(1)};
        if (r < 1.0) discard;
        float ang = atan(vUv.y, vUv.x);
        vec2 ring = vec2(cos(ang), sin(ang));
        float streamers = 0.65 + 0.35 * snoise(vec3(ring * 2.2, time * 0.01)) + 0.25 * snoise(vec3(ring * 7.0, 3.0 + time * 0.02));
        float inner = 0.12 * pow(r, -8.0);
        float outer = 0.004 * pow(r, -2.5) * streamers;
        float edge = 1.0 - smoothstep(${(CORONA_EXTENT * 0.6).toFixed(1)}, ${CORONA_EXTENT.toFixed(1)}, r);
        vec3 col = vec3(1.0, 0.9, 0.78) * radiance * (inner + outer) * edge * fade;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }) as THREE.ShaderMaterial & { uniforms: CoronaUniforms };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2 * CORONA_EXTENT, 2 * CORONA_EXTENT), material);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;
  return mesh;
}
