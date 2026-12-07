/**
 * Material dos planetas e luas: luz do Sol com fotometria de verdade.
 *
 * - A malha é só um envelope um pouco maior que o corpo. O shader acha a interseção exata do raio
 *   de visão com a esfera (o elipsoide, no referencial já escalado): daí saem a normal, o ponto
 *   do mapa e a cobertura da borda. O limbo fica redondo e liso em qualquer zoom, sem polígonos
 *   e sem serrilhado, mesmo sem MSAA.
 * - Lambert para superfícies com atmosfera, Lommel–Seeliger para regolito (Lua, Mercúrio, Plutão:
 *   a Lua cheia parece um disco chapado, sem escurecer na borda) e Minnaert para gigantes gasosos.
 * - Relevo real (mapa de declividade tirado de modelos de elevação): crateras e serras no terminador.
 * - Irradiância real: cai com 1/r² do Sol (1 = 1 UA). A câmera faz a exposição.
 * - Eclipses: sombra suave calculada pela sobreposição do disco solar com a Lua/Terra.
 * - Terra: oceano com reflexo do Sol, nuvens com sombra, luzes das cidades no lado noturno.
 * - Saturno: a sombra dos anéis no planeta.
 */
import * as THREE from "three";
import { ECLIPSE } from "./glsl";

export type Surface = "lambert" | "regolith" | "gas";

export interface PlanetOptions {
  surface: Surface;
  color: THREE.Color; // cor média (linear), usada até o mapa chegar
  earth?: boolean;
  ringShadow?: boolean;
}

const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
blank.needsUpdate = true;
/** Declividade nula (128 = 0): relevo plano até o mapa chegar. */
const level = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
level.needsUpdate = true;

export interface PlanetUniforms {
  [k: string]: THREE.IUniform;
  map: THREE.IUniform<THREE.Texture>;
  mapMix: THREE.IUniform<number>;
  mapGain: THREE.IUniform<number>;
  baseColor: THREE.IUniform<THREE.Color>;
  irradiance: THREE.IUniform<number>;
  sunPosView: THREE.IUniform<THREE.Vector3>;
  sunRadius: THREE.IUniform<number>;
  occluders: THREE.IUniform<THREE.Vector4[]>;
  occCount: THREE.IUniform<number>;
  sunDirLocal: THREE.IUniform<THREE.Vector3>;
  camObj: THREE.IUniform<THREE.Vector3>;
  proxy: THREE.IUniform<number>;
  reliefMap: THREE.IUniform<THREE.Texture>;
  relief: THREE.IUniform<number>;
  nightMap: THREE.IUniform<THREE.Texture>;
  nightMix: THREE.IUniform<number>;
  cloudMap: THREE.IUniform<THREE.Texture>;
  cloudChannel: THREE.IUniform<THREE.Vector4>;
  cloudMix: THREE.IUniform<number>;
  ringMap: THREE.IUniform<THREE.Texture>;
  ringInner: THREE.IUniform<number>;
  ringOuter: THREE.IUniform<number>;
  umbraTint: THREE.IUniform<THREE.Vector3>;
}

export function createPlanetMaterial(o: PlanetOptions): THREE.ShaderMaterial & { uniforms: PlanetUniforms } {
  const uniforms: PlanetUniforms = {
    map: { value: blank },
    mapMix: { value: 0 },
    mapGain: { value: 1 },
    baseColor: { value: o.color.clone() },
    irradiance: { value: 1 },
    sunPosView: { value: new THREE.Vector3() },
    sunRadius: { value: 695_700 },
    occluders: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    occCount: { value: 0 },
    sunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
    camObj: { value: new THREE.Vector3(0, 0, 10) },
    proxy: { value: 1.01 },
    reliefMap: { value: level },
    relief: { value: 0 },
    nightMap: { value: blank },
    nightMix: { value: 0 },
    cloudMap: { value: blank },
    cloudChannel: { value: new THREE.Vector4(1, 0, 0, 0) },
    cloudMix: { value: 0 },
    ringMap: { value: blank },
    ringInner: { value: 1 },
    ringOuter: { value: 2 },
    umbraTint: { value: new THREE.Vector3() },
  };
  const defines: Record<string, string> = {};
  if (o.surface === "regolith") defines.REGOLITH = "";
  if (o.surface === "gas") defines.GAS = "";
  if (o.earth) defines.EARTH = "";
  if (o.ringShadow) defines.RING_SHADOW = "";

  return new THREE.ShaderMaterial({
    uniforms,
    defines,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float proxy;
      varying vec3 vPosV;
      varying vec3 vObj;
      void main() {
        vec3 p = position * proxy;  // envelope: cobre o corpo e mais ~3 px de borda
        vObj = p;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vPosV = mv.xyz;
        gl_Position = projectionMatrix * mv;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      ${ECLIPSE}
      uniform mat3 normalMatrix;
      uniform vec3 camObj;
      uniform sampler2D map;
      uniform float mapMix;
      uniform float mapGain;
      uniform vec3 baseColor;
      uniform float irradiance;
      uniform vec3 sunDirLocal;
      uniform sampler2D reliefMap;
      uniform float relief;
      uniform sampler2D nightMap;
      uniform float nightMix;
      uniform sampler2D cloudMap;
      uniform vec4 cloudChannel;  // de qual canal vem a nuvem (R de um mapa só, ou o alfa do noturno)
      uniform float cloudMix;
      uniform sampler2D ringMap;
      uniform float ringInner;
      uniform float ringOuter;
      uniform vec3 umbraTint;
      varying vec3 vPosV;
      varying vec3 vObj;

      void main() {
        #include <logdepthbuf_fragment>
        // raio de visão no referencial do corpo, onde ele é a esfera unitária
        vec3 d = normalize(vObj - camObj);
        float B = dot(vObj, d);
        float h2 = max(dot(vObj, vObj) - B * B, 0.0);  // distância² do raio ao centro
        float h = sqrt(h2);
        // cobertura do pixel pela esfera: a borda vira um degradê de 1 px
        float cover = clamp((1.0 - h) / max(fwidth(h), 1e-7) + 0.5, 0.0, 1.0);
        // ponto da superfície (no anel de borda, o ponto do limbo mais próximo)
        vec3 P = normalize(vObj + d * (-B - sqrt(max(1.0 - h2, 0.0))));

        // mapa equiretangular: u = 0,5 em +X (longitude 0), leste para −Z, norte em +Y.
        // Gradientes sem a costura do atan (lá u salta de 1 para 0 e o mipmap explodiria).
        vec2 uv = vec2(fract(atan(P.z, -P.x) / 6.2831853), 0.5 + asin(clamp(P.y, -1.0, 1.0)) / 3.1415927);
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        float u2 = fract(uv.x + 0.5);
        float dx2 = dFdx(u2), dy2 = dFdy(u2);
        if (abs(dx2) + abs(dy2) < abs(dx.x) + abs(dy.x)) { dx.x = dx2; dy.x = dy2; }

        vec4 tex = textureGrad(map, uv, dx, dy);
        vec3 albedo = mix(baseColor, tex.rgb * mapGain, mapMix);

        // base local: leste e norte
        float cosLat = max(length(P.xz), 1e-4);
        vec3 east = vec3(P.z, 0.0, -P.x) / cosLat;
        vec3 north = cross(P, east);

        // relevo: a declividade inclina a normal (leste, norte); sem mapa de relevo, nem lê
        vec3 Nobj = P;
        if (relief > 0.0) {
          vec2 slope = textureGrad(reliefMap, uv, dx, dy).rg * 2.0 - 1.0;
          Nobj = normalize(P + relief * (slope.x * east + slope.y * north));
        }

        vec3 N = normalize(normalMatrix * Nobj);
        vec3 Ng = normalize(normalMatrix * P);
        vec3 V = normalize(-vPosV);
        vec3 L = normalize(sunPosView - vPosV);
        float mu0 = dot(N, L);
        // ângulo de visão pela esfera lisa: com a normal do relevo, facetas viradas para longe de nós
        // perto da borda dariam μ ≈ 0 e o Lommel–Seeliger as faria brilhar em dobro ("faíscas" no limbo)
        float mu = max(dot(Ng, V), 1e-3);
        // o relevo não acende o lado noturno: só os picos logo além do terminador pegam Sol
        float day = smoothstep(-0.035, 0.01, dot(Ng, L));

        float vis = sunVisibility(vPosV);

        #ifdef RING_SHADOW
          // raio do ponto até o Sol cruzando o plano dos anéis (y = 0 no referencial do planeta).
          // Derivadas fora do "if": dentro dele, as implícitas do mipmap seriam indefinidas
          float sy = abs(sunDirLocal.y) > 1e-4 ? sunDirLocal.y : 1e-4;
          float tr = -P.y / sy;
          float ru = (length((P + sunDirLocal * tr).xz) - ringInner) / (ringOuter - ringInner);
          float rdx = dFdx(ru), rdy = dFdy(ru);
          if (tr > 0.0 && ru > 0.0 && ru < 1.0)
            vis *= 1.0 - 0.92 * textureGrad(ringMap, vec2(ru, 0.5), vec2(rdx, 0.0), vec2(rdy, 0.0)).a;
        #endif

        float shade;
        #if defined(REGOLITH)
          shade = mu0 > 0.0 ? 2.0 * mu0 / (mu0 + mu) : 0.0;          // Lommel–Seeliger
        #elif defined(GAS)
          shade = mu0 > 0.0 ? mu0 * pow(mu0 * mu, 0.15) : 0.0;     // Minnaert, k = 1,15: μ0^k·μ^(k−1)
        #else
          shade = max(mu0, 0.0);                                    // Lambert
        #endif
        shade *= day;

        vec3 color;
        #ifdef EARTH
          // (cada leitura de textura só onde aparece: sem GPU, são o grosso do custo por pixel)
          vec3 n = P;
          float cloud = smoothstep(0.1, 0.9, dot(textureGrad(cloudMap, uv, dx, dy), cloudChannel)) * cloudMix;
          float mu0g = dot(Ng, L);
          // sombra das nuvens, só no lado de dia: a nuvem que tapa o Sol fica deslocada na direção dele
          float cshadow = 0.0;
          if (shade > 0.0) {
            float m0 = max(dot(n, sunDirLocal), 0.08);
            vec3 tang = sunDirLocal - n * dot(n, sunDirLocal);
            vec2 off = vec2(dot(tang, east) / (max(cosLat, 0.05) * 6.2831853), dot(tang, north) / 3.1415927) * (0.0025 / m0);
            cshadow = smoothstep(0.1, 0.9, dot(textureGrad(cloudMap, uv + off, dx, dy), cloudChannel)) * cloudMix;
          }
          float ocean = tex.a * mapMix * (1.0 - cloud);
          // o azul do mapa já traz o céu "embutido"; aqui o Rayleigh vem da atmosfera de verdade,
          // então o mar volta ao albedo real (~0,03–0,07): azul-marinho, não ciano
          albedo *= mix(vec3(1.0), vec3(0.45, 0.5, 0.42), tex.a * mapMix);
          vec3 surface = mix(albedo, vec3(0.78, 0.8, 0.83), cloud);
          float lit = shade * vis * (1.0 - 0.55 * cshadow * (1.0 - cloud));
          color = surface * lit * irradiance;
          // reflexo do Sol no mar (Blinn–Phong normalizado + Fresnel de Schlick)
          if (ocean > 0.0 && mu0g > 0.0) {
            vec3 H = normalize(L + V);
            float fres = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
            float spec = pow(max(dot(Ng, H), 0.0), 240.0) * 38.0 * fres;
            color += vec3(1.0, 0.96, 0.9) * spec * ocean * mu0g * vis * irradiance;
          }
          // luzes das cidades: só no lado noturno, atenuadas pelas nuvens
          float night = smoothstep(0.06, -0.12, mu0g) * nightMix * (1.0 - 0.75 * cloud);
          // ponto de preto: o fundo do mapa (~1% de cinza, com blocos da compressão) viraria faixas
          // quando a exposição sobe no lado noturno; as luzes em si ficam iguais
          if (night > 0.0) color += max(textureGrad(nightMap, uv, dx, dy).rgb - 0.003, 0.0) * night * 0.045;
          // crepúsculo: o céu ainda iluminado manda ~1% da luz do dia logo além do terminador
          // (proporcional ao albedo: nuvens ganham um tom azulado, o mar quase nada)
          color += surface * vec3(0.5, 0.65, 1.0) * 0.012 * smoothstep(-0.1, 0.0, mu0g)
                   * (1.0 - smoothstep(0.0, 0.08, mu0g)) * irradiance * vis;
        #else
          color = albedo * shade * vis * irradiance;
          // eclipse lunar: a luz do Sol refratada pela atmosfera da Terra deixa a Lua avermelhada
          color += albedo * shade * (1.0 - vis) * irradiance * umbraTint;
        #endif

        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        if (cover <= 0.0) discard;
        gl_FragColor *= cover;  // alfa pré-multiplicado: a borda se mistura com o céu
      }`,
    // a borda suave precisa de mistura, mas o corpo continua na passada opaca (escreve profundidade)
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  }) as THREE.ShaderMaterial & { uniforms: PlanetUniforms };
}
