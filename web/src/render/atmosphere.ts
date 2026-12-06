/**
 * Atmosferas com espalhamento simples (Rayleigh + Mie), integradas ao longo do raio de visão.
 *
 * Tudo no referencial do planeta, em unidades do raio equatorial (o planeta é a esfera unitária,
 * inclusive os achatados). A luz do Sol que chega a cada amostra atravessa o ar e se avermelha:
 * daí o crepúsculo laranja na linha do terminador e o anel azul no limbo, de graça.
 * A mistura usa a transmitância: cor = espalhado + fundo × T.
 */
import * as THREE from "three";
import { PHASE } from "./glsl";

export interface AtmosphereParams {
  top: number; // raio do topo, em raios equatoriais
  hR: number; // altura de escala de Rayleigh (raios)
  hM: number; // altura de escala de Mie/poeira (raios)
  betaR: [number, number, number]; // coeficientes de espalhamento por raio equatorial, ao nível 0
  betaM: number;
  mieColor: [number, number, number];
  g: number; // assimetria de Mie
  gain?: number;
}

/** Parâmetros físicos aproximados (Terra: β de Rayleigh a 680/550/440 nm, H = 8 km). */
export const ATMOSPHERES: Record<string, AtmosphereParams> = {
  earth: { top: 1.0135, hR: 8 / 6378, hM: 2.0 / 6378, betaR: [37, 86, 211], betaM: 120, mieColor: [1, 1, 1], g: 0.76 },
  venus: { top: 1.022, hR: 16 / 6052, hM: 12 / 6052, betaR: [6, 14, 34], betaM: 70, mieColor: [1, 0.9, 0.72], g: 0.7 },
  // poeira: τ ≈ 0,2 na vertical (céu limpo de Marte); com 0,4 o disco inteiro ficava "lavado"
  mars: { top: 1.026, hR: 11 / 3396, hM: 11 / 3396, betaR: [0.22, 0.5, 1.25], betaM: 65, mieColor: [1, 0.74, 0.52], g: 0.65 },
  jupiter: { top: 1.006, hR: 30 / 71492, hM: 30 / 71492, betaR: [2.4, 5.5, 13], betaM: 25, mieColor: [1, 0.95, 0.85], g: 0.6, gain: 0.7 },
  saturn: { top: 1.008, hR: 60 / 60268, hM: 60 / 60268, betaR: [1.6, 3.6, 8.8], betaM: 14, mieColor: [1, 0.9, 0.7], g: 0.6, gain: 0.7 },
  uranus: { top: 1.01, hR: 28 / 25559, hM: 28 / 25559, betaR: [6, 18, 30], betaM: 8, mieColor: [0.8, 0.95, 1], g: 0.6 },
  neptune: { top: 1.01, hR: 20 / 24764, hM: 20 / 24764, betaR: [5, 16, 40], betaM: 8, mieColor: [0.8, 0.9, 1], g: 0.6 },
  // a névoa azul de Plutão (New Horizons): camadas de tolinas até ~200 km
  pluto: { top: 1.16, hR: 50 / 1188, hM: 50 / 1188, betaR: [0.35, 0.8, 1.9], betaM: 0.4, mieColor: [0.7, 0.85, 1], g: 0.7, gain: 1.6 },
};

export interface AtmosphereUniforms {
  [k: string]: THREE.IUniform;
  camLocal: THREE.IUniform<THREE.Vector3>;
  sunDirLocal: THREE.IUniform<THREE.Vector3>;
  irradiance: THREE.IUniform<number>;
  visibility: THREE.IUniform<number>;
}

export function createAtmosphere(p: AtmosphereParams): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial & { uniforms: AtmosphereUniforms }> {
  const uniforms: AtmosphereUniforms = {
    camLocal: { value: new THREE.Vector3(0, 0, 10) },
    sunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    irradiance: { value: 1 },
    visibility: { value: 1 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    defines: {
      TOP: p.top.toFixed(6),
      H_R: p.hR.toExponential(6),
      H_M: p.hM.toExponential(6),
      BETA_R: `vec3(${p.betaR.map((x) => x.toFixed(4)).join(",")})`,
      BETA_M: `vec3(${p.mieColor.map((c) => (c * p.betaM).toFixed(4)).join(",")})`,
      EXT_M: (p.betaM * 1.1).toFixed(4),
      MIE_G: p.g.toFixed(3),
      GAIN: ((p.gain ?? 1) * Math.PI).toFixed(4),
    },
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
      ${PHASE}
      #define NS 10
      #define NL 4
      uniform vec3 camLocal;
      uniform vec3 sunDirLocal;
      uniform float irradiance;
      uniform float visibility;
      varying vec3 vLocal;

      bool sphere(vec3 o, vec3 d, float r, out float t0, out float t1) {
        float b = dot(o, d);
        float c = dot(o, o) - r * r;
        float h = b * b - c;
        if (h < 0.0) return false;
        h = sqrt(h);
        t0 = -b - h;
        t1 = -b + h;
        return true;
      }

      void main() {
        #include <logdepthbuf_fragment>
        vec3 o = camLocal;
        vec3 d = normalize(vLocal - camLocal);
        float t0, t1;
        if (!sphere(o, d, TOP, t0, t1)) discard;
        t0 = max(t0, 0.0);
        float p0, p1;
        if (sphere(o, d, 1.0, p0, p1) && p0 > 0.0) t1 = min(t1, p0);
        if (t1 <= t0) discard;

        vec3 L = normalize(sunDirLocal);
        float ds = (t1 - t0) / float(NS);
        float odR = 0.0, odM = 0.0;
        vec3 sumR = vec3(0.0), sumM = vec3(0.0);
        for (int i = 0; i < NS; i++) {
          vec3 p = o + d * (t0 + (float(i) + 0.5) * ds);
          float h = max(length(p) - 1.0, 0.0);
          float rR = exp(-h / H_R) * ds;
          float rM = exp(-h / H_M) * ds;
          odR += 0.5 * rR;
          odM += 0.5 * rM;
          float q0, q1;
          bool lit = !(sphere(p, L, 1.0, q0, q1) && q0 > 0.0);  // o planeta tapa o Sol?
          if (lit) {
            sphere(p, L, TOP, q0, q1);
            float lds = q1 / float(NL);
            float lR = 0.0, lM = 0.0;
            for (int j = 0; j < NL; j++) {
              float hq = max(length(p + L * ((float(j) + 0.5) * lds)) - 1.0, 0.0);
              lR += exp(-hq / H_R) * lds;
              lM += exp(-hq / H_M) * lds;
            }
            vec3 att = exp(-(BETA_R * (odR + lR) + EXT_M * (odM + lM)));
            sumR += att * rR;
            sumM += att * rM;
          }
          odR += 0.5 * rR;
          odM += 0.5 * rM;
        }
        float c = dot(d, L);
        vec3 inscatter = (sumR * BETA_R * phaseRayleigh(c) + sumM * BETA_M * phaseHG(c, MIE_G))
                         * irradiance * visibility * GAIN;
        vec3 T = exp(-(BETA_R * odR + EXT_M * odM));
        gl_FragColor = vec4(inscatter, dot(T, vec3(0.3333)));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.SrcAlphaFactor,
  }) as THREE.ShaderMaterial & { uniforms: AtmosphereUniforms };
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(p.top, 96, 48), material);
  mesh.renderOrder = 2;
  return mesh;
}
