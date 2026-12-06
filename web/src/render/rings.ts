/**
 * Anéis planetários: perfil radial real (cor + opacidade), lado iluminado × lado escuro
 * e a sombra do planeta sobre os anéis. O planeta é a esfera unitária no referencial local.
 */
import * as THREE from "three";

export interface RingUniforms {
  [k: string]: THREE.IUniform;
  ringMap: THREE.IUniform<THREE.Texture>;
  inner: THREE.IUniform<number>;
  outer: THREE.IUniform<number>;
  sunDirLocal: THREE.IUniform<THREE.Vector3>;
  camLocal: THREE.IUniform<THREE.Vector3>;
  irradiance: THREE.IUniform<number>;
  gain: THREE.IUniform<number>;
}

export type RingMesh = THREE.Mesh<THREE.RingGeometry, THREE.ShaderMaterial & { uniforms: RingUniforms }>;

/** innerR/outerR em raios equatoriais do planeta. */
export function createRings(map: THREE.Texture, innerR: number, outerR: number, gain = 1): RingMesh {
  const geom = new THREE.RingGeometry(innerR, outerR, 256, 1);
  geom.rotateX(-Math.PI / 2); // plano do equador (y = 0)
  const uniforms: RingUniforms = {
    ringMap: { value: map },
    inner: { value: innerR },
    outer: { value: outerR },
    sunDirLocal: { value: new THREE.Vector3(1, 0.3, 0) },
    camLocal: { value: new THREE.Vector3(0, 1, 5) },
    irradiance: { value: 1 },
    gain: { value: gain },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vLocal;
      void main() {
        vLocal = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform sampler2D ringMap;
      uniform float inner;
      uniform float outer;
      uniform vec3 sunDirLocal;
      uniform vec3 camLocal;
      uniform float irradiance;
      uniform float gain;
      varying vec3 vLocal;
      void main() {
        #include <logdepthbuf_fragment>
        float r = length(vLocal.xz);
        float u = (r - inner) / (outer - inner);
        if (u < 0.0 || u > 1.0) discard;
        vec4 c = texture2D(ringMap, vec2(u, 0.5));
        float a = c.a;
        if (a < 0.003) discard;
        vec3 L = normalize(sunDirLocal);
        // sombra do planeta: o raio até o Sol passa pela esfera unitária?
        float b = dot(vLocal, L);
        float dmin = sqrt(max(dot(vLocal, vLocal) - b * b, 0.0));
        float shadow = b < 0.0 ? smoothstep(0.985, 1.01, dmin) : 1.0;
        // lado iluminado: reflexão; lado escuro: só a luz que atravessa as partes finas
        bool sameSide = (L.y > 0.0) == (camLocal.y > 0.0);
        float muS = abs(L.y);
        float lit = sameSide ? (0.35 + 0.65 * sqrt(muS)) : (1.0 - a) * 1.6 * (0.2 + 0.8 * sqrt(muS));
        vec3 col = c.rgb * lit * shadow * irradiance * gain;
        gl_FragColor = vec4(col * a, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  }) as THREE.ShaderMaterial & { uniforms: RingUniforms };
  const mesh = new THREE.Mesh(geom, material);
  mesh.renderOrder = 3;
  return mesh;
}

/**
 * Anéis de Urano (Voyager 2, ocultações estelares): estreitos e escuros (albedo ~0,02).
 * Raios em km do centro; larguras alargadas para aparecerem (o ε tem 20–96 km).
 */
export function uranusRingTexture(radiusKm: number): { texture: THREE.DataTexture; inner: number; outer: number } {
  const rings: [number, number, number][] = [
    [41_837, 60, 0.35], [42_234, 60, 0.35], [42_571, 60, 0.35], // 6, 5, 4
    [44_718, 120, 0.55], [45_661, 120, 0.55], // α, β
    [47_176, 70, 0.4], [47_627, 70, 0.45], [48_300, 90, 0.55], // η, γ, δ
    [50_024, 60, 0.3], [51_149, 220, 0.9], // λ, ε
  ];
  const inner = 41_000, outer = 52_000, n = 2048;
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const r = inner + ((outer - inner) * i) / (n - 1);
    let a = 0;
    for (const [rc, w, op] of rings) a = Math.max(a, op * Math.exp(-(((r - rc) / (w / 2)) ** 2)));
    data.set([110, 112, 118, Math.round(255 * a)], i * 4);
  }
  const texture = new THREE.DataTexture(data, n, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, inner: inner / radiusKm, outer: outer / radiusKm };
}

/** Perfil procedural de Saturno (usado só se o mapa real não estiver disponível). */
export function saturnFallbackTexture(innerKm: number, outerKm: number): THREE.DataTexture {
  const n = 1024;
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const r = innerKm + (i / (n - 1)) * (outerKm - innerKm);
    let a = 0;
    if (r < 92_000) a = 0.12;
    else if (r < 117_580) a = 0.85;
    else if (r < 122_170) a = 0.05;
    else if (r < 136_775) a = 0.6;
    if (r > 133_400 && r < 133_740) a = 0;
    const tone = r < 92_000 ? 0.75 : 1;
    data.set([222 * tone, 204 * tone, 160 * tone, Math.round(255 * a)], i * 4);
  }
  const t = new THREE.DataTexture(data, n, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
