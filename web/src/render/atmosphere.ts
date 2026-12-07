/**
 * Atmosferas com espalhamento simples (Rayleigh + Mie), integradas ao longo do raio de visão.
 *
 * Tudo no referencial do planeta, em unidades do raio equatorial (o planeta é a esfera unitária,
 * inclusive os achatados). A luz do Sol que chega a cada amostra atravessa o ar e se avermelha:
 * daí o crepúsculo laranja na linha do terminador e o anel azul no limbo, de graça.
 * A mistura usa a transmitância: cor = espalhado + fundo × T.
 *
 * A profundidade óptica do caminho de cada amostra até o Sol vem de uma tabela pré-calculada
 * (altitude × ângulo do Sol, como em Bruneton & Neyret 2008), não de um laço dentro do laço:
 * 1 leitura de textura no lugar de 4 passos com 8 exponenciais. Sem GPU, isso era o item
 * mais caro de um close da Terra (59 ms por quadro).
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

/** Amostras ao longo do raio de visão: 10 numa GPU, menos no modo leve (definido antes de criar). */
export const ATMOSPHERE_QUALITY = { samples: 10 };

const LUT_W = 64; // ângulo do Sol, de rente ao horizonte (x = 0) até o zênite (x = 1)
const LUT_H = 32; // altitude, do chão (y = 0) ao topo (y = 1)

/**
 * Tabela (Rayleigh, Mie) da profundidade óptica de um ponto até o topo do ar, na direção do Sol,
 * em raios equatoriais × densidade relativa. Mapeamentos em raiz quadrada concentram as linhas
 * perto do chão e as colunas perto do horizonte, onde tudo muda depressa.
 */
function sunDepthTable(p: AtmosphereParams): THREE.DataTexture {
  const data = new Uint16Array(LUT_W * LUT_H * 2);
  const top = p.top, steps = 40;
  for (let j = 0; j < LUT_H; j++) {
    const y = j / (LUT_H - 1);
    const r = 1 + y * y * (top - 1);
    const muHor = -Math.sqrt(Math.max(0, 1 - 1 / (r * r)));
    for (let i = 0; i < LUT_W; i++) {
      const x = i / (LUT_W - 1);
      const mu = muHor + x * x * (1 - muHor);
      const b = r * mu;
      const exit = -b + Math.sqrt(Math.max(0, b * b - r * r + top * top));
      const dt = exit / steps;
      let dR = 0, dM = 0;
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) * dt;
        const h = Math.max(0, Math.sqrt(r * r + t * t + 2 * t * b) - 1);
        dR += Math.exp(-h / p.hR);
        dM += Math.exp(-h / p.hM);
      }
      const o = (j * LUT_W + i) * 2;
      data[o] = THREE.DataUtils.toHalfFloat(dR * dt);
      data[o + 1] = THREE.DataUtils.toHalfFloat(dM * dt);
    }
  }
  const tex = new THREE.DataTexture(data, LUT_W, LUT_H, THREE.RGFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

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
    sunDepth: { value: sunDepthTable(p) },
  };
  // densidade da poeira a partir da do ar, quando as alturas de escala permitem (uma exponencial a
  // menos por amostra): iguais na maioria dos planetas; na Terra, H_R = 4 H_M → e^(−h/H_M) = (e^(−h/H_R))⁴
  const ratio = p.hR / p.hM;
  const mieFromR = Math.abs(ratio - 1) < 1e-6 ? { MIE_SAME: "" } : Math.abs(ratio - 4) < 1e-6 ? { MIE_POW4: "" } : {};
  const material = new THREE.ShaderMaterial({
    uniforms,
    defines: {
      ...mieFromR,
      NS: ATMOSPHERE_QUALITY.samples,
      LUT_SIZE: `vec2(${LUT_W}.0, ${LUT_H}.0)`,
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
      uniform sampler2D sunDepth;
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
          float r = length(p);
          float h = max(r - 1.0, 0.0);
          float eR = exp(-h / H_R);
          #if defined(MIE_SAME)
            float eM = eR;
          #elif defined(MIE_POW4)
            float eM = eR * eR; eM *= eM;
          #else
            float eM = exp(-h / H_M);
          #endif
          float rR = eR * ds;
          float rM = eM * ds;
          odR += 0.5 * rR;
          odM += 0.5 * rM;
          // o planeta tapa o Sol se o raio até ele desce abaixo do horizonte local
          float mu = dot(p, L) / r;
          float muHor = -sqrt(max(1.0 - 1.0 / (r * r), 0.0));
          if (mu > muHor) {
            vec2 xy = sqrt(clamp(vec2((mu - muHor) / (1.0 - muHor), h / (TOP - 1.0)), 0.0, 1.0));
            vec2 l = textureLod(sunDepth, (xy * (LUT_SIZE - 1.0) + 0.5) / LUT_SIZE, 0.0).rg;
            vec3 att = exp(-(BETA_R * (odR + l.x) + EXT_M * (odM + l.y)));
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
