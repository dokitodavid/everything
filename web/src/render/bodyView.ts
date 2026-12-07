/**
 * Representação visual de um corpo: esfera (achatada nos polos, quando é o caso) orientada pelo
 * polo IAU, material com luz física, atmosfera, anéis, rótulo e órbita com rastro.
 *
 * Os mapas reais chegam sob demanda: o corpo só pede o seu quando fica grande na tela, troca
 * da cor média para o mapa com um esmaecimento, e devolve a memória quando fica pequeno por muito tempo.
 */
import * as THREE from "three";
import type { BodyInfo, TextureManifest } from "../api";
import type { Vec3 } from "../physics/vec3";
import { ATMOSPHERES, createAtmosphere, type AtmosphereUniforms } from "./atmosphere";
import { eclToScene } from "./coords";
import { createPlanetMaterial, type PlanetUniforms, type Surface } from "./planetMaterial";
import { createRings, saturnFallbackTexture, uranusRingTexture, type RingMesh } from "./rings";
import { createCorona, createSunMaterial, type CoronaUniforms, type SunUniforms } from "./sun";
import type { TextureStore } from "./textureStore";

const J2000_JD = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
export const ORBIT_SEGMENTS = 360;
/** Tamanho do buffer de desenho (px do dispositivo), para as fitas de órbita: main.ts atualiza. */
export const ORBIT_RESOLUTION = { value: new THREE.Vector2(1, 1) };
const MIN_PIXELS = 2.5; // raio mínimo na tela para o corpo não sumir
const LOAD_PX = 14; // raio na tela a partir do qual o mapa real é pedido
const RELEASE_PX = 2; // abaixo disso por RELEASE_MS, o mapa é devolvido
const RELEASE_MS = 30_000;
const FADE_MS = 900;
// o mapa 4k tem 4096/2π ≈ 650 texels por radiano: no centro do disco, um texel por pixel quando o raio
// chega a ~650 px do buffer de desenho. Abaixo disso, o 8k não se vê (o mipmap 1 dele é o próprio 4k)
// e só custa download e ~170 MB de memória de vídeo por mapa; acima, o 4k começaria a ampliar
const HI_PX = 650;
/** Exagero do relevo (as declividades reais, a 2–3 km por pixel, quase não aparecem fora do terminador). */
const RELIEF_GAIN: Record<string, number> = { moon: 2.2, mars: 2.6 };

/** Albedo geométrico (refletância média) e fotometria de cada corpo. */
export const LOOKS: Record<string, { surface: Surface; albedo: number }> = {
  mercury: { surface: "regolith", albedo: 0.142 },
  venus: { surface: "lambert", albedo: 0.689 },
  earth: { surface: "lambert", albedo: 0.3 },
  moon: { surface: "regolith", albedo: 0.12 },
  mars: { surface: "lambert", albedo: 0.17 },
  jupiter: { surface: "gas", albedo: 0.538 },
  saturn: { surface: "gas", albedo: 0.499 },
  uranus: { surface: "gas", albedo: 0.488 },
  neptune: { surface: "gas", albedo: 0.442 },
  pluto: { surface: "regolith", albedo: 0.52 },
};

type PlanetMaterial = ReturnType<typeof createPlanetMaterial>;
type SunMaterial = ReturnType<typeof createSunMaterial>;
type AtmosphereMesh = ReturnType<typeof createAtmosphere>;

/** Declividade nula (128, 128): relevo plano. */
const levelTex = (() => {
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
})();
const blankTex = (() => {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  t.needsUpdate = true;
  return t;
})();

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

export interface LightingFrame {
  sunWorld: THREE.Vector3; // posição do Sol na cena
  sunView: THREE.Vector3; // no referencial da câmera
  camWorld: THREE.Vector3;
  irradiance: number; // (1 UA / r)², já com o reforço de "ponto" se o corpo está minúsculo
  occluders: THREE.Vector4[]; // (centro no referencial da câmera, raio real)
  time: number; // s (relógio real, para animações)
  cameraSunVisibility: number; // fração do disco solar visível da câmera (eclipses)
}

export class BodyView {
  readonly group = new THREE.Group(); // posição relativa à origem flutuante
  readonly orient = new THREE.Group(); // eixo do polo; escala = raios (equatorial, polar, equatorial)
  readonly spin = new THREE.Group(); // rotação diária em torno do polo
  readonly mesh: THREE.Mesh;
  readonly material: PlanetMaterial | SunMaterial;
  readonly label: HTMLDivElement;
  readonly orbitLine: THREE.Mesh | null = null;
  private orbitBuffer: THREE.InstancedInterleavedBuffer | null = null;
  readonly state = new Float64Array(6); // eclíptico J2000, km e km/s
  readonly isSun: boolean;
  readonly albedo: number;
  readonly eqRadius: number;
  readonly polRadius: number;
  hasState = false;
  displayScale = 1; // > 1 quando o corpo é desenhado maior para não sumir
  displayRadius: number; // km
  pixelRadius = 0; // raio verdadeiro na tela (px CSS)
  bufferRadius = 0; // o mesmo, em px do buffer de desenho (px CSS × resolução)
  distanceToCamera = Infinity;
  atmosphere: AtmosphereMesh | null = null;
  rings: RingMesh | null = null;
  corona: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial & { uniforms: CoronaUniforms }> | null = null;
  private readonly orbitPositions: Float32Array | null = null;
  private prefetchRequested = false;
  private tex: {
    state: "none" | "loading" | "ready"; readyAt: number; smallSince: number; generation: number;
    files: string[]; relief: number; clouds: boolean; night: boolean; hi: boolean; upgrading: boolean;
    retryAt: number; // depois de uma falha (servidor fora, arquivo faltando), espera antes de pedir de novo
  } = {
    state: "none", readyAt: 0, smallSince: 0, generation: 0, files: [], relief: 0, clouds: false, night: false,
    hi: false, upgrading: false, retryAt: 0,
  };

  constructor(
    readonly info: BodyInfo,
    labelLayer: HTMLElement,
    onSelect: (id: string) => void,
    private readonly store: TextureStore | null,
  ) {
    this.isSun = info.kind === "star";
    this.eqRadius = info.equatorial_radius_km || info.radius_km;
    this.polRadius = info.polar_radius_km || info.radius_km;
    this.displayRadius = this.eqRadius;
    const look = LOOKS[info.id] ?? { surface: "lambert" as Surface, albedo: 0.3 };
    this.albedo = look.albedo;

    if (this.isSun) {
      this.material = createSunMaterial();
    } else {
      // cor do catálogo (sRGB) → linear, normalizada para o albedo do corpo
      const c = new THREE.Color(info.color);
      const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      c.multiplyScalar(look.albedo / Math.max(lum, 1e-3));
      this.material = createPlanetMaterial({
        surface: look.surface,
        color: c,
        earth: info.id === "earth",
        ringShadow: info.id === "saturn",
      });
    }
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), this.material);
    this.mesh.userData.bodyId = info.id;
    this.spin.add(this.mesh);
    this.orient.add(this.spin);
    this.group.add(this.orient);

    // eixo de rotação: X = nó ascendente do equador (origem do meridiano), Y = polo norte
    const x = eclToScene(info.node_ecl).normalize();
    const y = eclToScene(info.pole_ecl).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    this.orient.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));

    if (this.isSun) {
      this.corona = createCorona();
      this.group.add(this.corona);
    }
    const atmo = ATMOSPHERES[info.id];
    if (atmo) {
      this.atmosphere = createAtmosphere(atmo);
      this.orient.add(this.atmosphere);
    }
    if (info.id === "saturn") this.buildSaturnRings(store?.manifest ?? null);
    if (info.id === "uranus") {
      const u = uranusRingTexture(this.eqRadius);
      this.rings = createRings(u.texture, u.inner, u.outer, 0.35);
      this.orient.add(this.rings);
    }

    if (info.parent) {
      // fita em espaço de tela: cada segmento é um retângulo instanciado que lê o ponto i e o i+1
      // do mesmo buffer (passo 3, deslocamentos 0 e 3); a borda suave sai no shader
      this.orbitPositions = new Float32Array((ORBIT_SEGMENTS + 1) * 3);
      const buf = new THREE.InstancedInterleavedBuffer(this.orbitPositions, 3, 1);
      buf.setUsage(THREE.DynamicDrawUsage);
      this.orbitBuffer = buf;
      const geom = new THREE.InstancedBufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
      geom.setIndex([0, 1, 2, 0, 2, 3]);
      geom.setAttribute("instanceStart", new THREE.InterleavedBufferAttribute(buf, 3, 0));
      geom.setAttribute("instanceEnd", new THREE.InterleavedBufferAttribute(buf, 3, 3));
      geom.instanceCount = ORBIT_SEGMENTS;
      this.orbitLine = new THREE.Mesh(geom, orbitMaterial(info.color));
      this.orbitLine.frustumCulled = false;
      this.orbitLine.visible = false;
      this.orbitLine.rotation.x = -Math.PI / 2; // eclíptico (x, y, z) -> cena (x, z, −y)
    }

    this.label = document.createElement("div");
    this.label.className = `label label-${info.kind}`;
    this.label.textContent = info.name;
    this.label.addEventListener("click", () => onSelect(info.id));
    labelLayer.appendChild(this.label);
  }

  get position(): Vec3 {
    return [this.state[0], this.state[1], this.state[2]];
  }
  get velocity(): Vec3 {
    return [this.state[3], this.state[4], this.state[5]];
  }
  get planetUniforms(): PlanetUniforms | null {
    return this.isSun ? null : (this.material as PlanetMaterial).uniforms;
  }
  get sunUniforms(): SunUniforms | null {
    return this.isSun ? (this.material as SunMaterial).uniforms : null;
  }
  /** Raio de enquadramento: inclui os anéis. */
  get frameRadius(): number {
    if (this.info.id === "saturn") return this.eqRadius * 2.35;
    return this.eqRadius;
  }

  private buildSaturnRings(manifest: TextureManifest | null): void {
    const spec = manifest?.rings.saturn;
    const innerKm = spec?.inner_km ?? 74_658;
    const outerKm = spec?.outer_km ?? 136_775;
    const fallback = saturnFallbackTexture(innerKm, outerKm);
    const inner = innerKm / this.eqRadius, outer = outerKm / this.eqRadius;
    this.rings = createRings(fallback, inner, outer, 0.75);
    this.orient.add(this.rings);
    const u = this.planetUniforms!;
    u.ringMap.value = fallback;
    u.ringInner.value = inner;
    u.ringOuter.value = outer;
    if (spec && this.store) {
      this.store.load(spec.file, { mipmaps: true, repeatS: false }).then((tex) => {
        this.rings!.material.uniforms.ringMap.value = tex;
        // o mapa real é bem mais escuro que o procedural: o anel B (~0,25 linear) vira albedo ~0,55
        this.rings!.material.uniforms.gain.value = 2.2;
        u.ringMap.value = tex;
        fallback.dispose();
      }).catch((e) => console.warn("anéis de Saturno: mapa indisponível", e));
    }
  }

  /** Mapa procedural (quando o servidor não tem os mapas reais). */
  setFallbackMap(tex: THREE.Texture): void {
    const u = this.planetUniforms;
    if (!u) return;
    u.map.value = tex;
    u.mapGain.value = 1;
    u.mapMix.value = 1;
  }

  /** Rotação própria: W = W0 + Ẇ·d (IAU), d = dias desde J2000. */
  updateRotation(unixSeconds: number): void {
    const d = unixSeconds / 86_400 + UNIX_EPOCH_JD - J2000_JD;
    const w = (this.info.w0_deg + this.info.wdot_deg_per_day * d) % 360;
    this.spin.rotation.y = THREE.MathUtils.degToRad(w);
  }

  /** Mantém o corpo visível como um ponto de alguns pixels quando está longe. */
  updateScale(camera: THREE.PerspectiveCamera, viewportHeight: number): void {
    const dist = camera.position.distanceTo(this.group.position);
    this.distanceToCamera = dist;
    const kmPerPixel = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / viewportHeight;
    this.pixelRadius = this.eqRadius / kmPerPixel;
    this.bufferRadius = (this.pixelRadius * ORBIT_RESOLUTION.value.y) / viewportHeight;
    this.displayScale = Math.max(1, (MIN_PIXELS * kmPerPixel) / this.eqRadius);
    this.displayRadius = this.eqRadius * this.displayScale;
    const s = this.displayScale;
    this.orient.scale.set(this.eqRadius * s, this.polRadius * s, this.eqRadius * s);
    if (this.corona) {
      this.corona.scale.setScalar(this.eqRadius * s);
      this.corona.quaternion.copy(camera.quaternion);
      // de perto a coroa; de longe, o ofuscamento da lente faz esse papel
      this.corona.material.uniforms.fade.value = THREE.MathUtils.smoothstep(this.pixelRadius, 12, 60);
      this.corona.visible = this.corona.material.uniforms.fade.value > 0.002;
    }
  }

  /** Uniforms de luz: posição do Sol, irradiância, eclipses, referenciais locais. Chame após updateMatrixWorld. */
  updateLighting(f: LightingFrame): void {
    const su = this.sunUniforms;
    if (su) {
      _m.copy(this.mesh.matrixWorld).invert();
      su.camObj.value.copy(f.camWorld).applyMatrix4(_m);
      su.proxy.value = 1 + Math.min(1, 3 / Math.max(1, this.pixelRadius * this.displayScale));
      su.time.value = f.time;
      if (this.corona) this.corona.material.uniforms.time.value = f.time;
      return;
    }
    const u = this.planetUniforms!;
    u.sunPosView.value.copy(f.sunView);
    u.irradiance.value = f.irradiance;
    u.occCount.value = f.occluders.length;
    for (let i = 0; i < f.occluders.length && i < u.occluders.value.length; i++) u.occluders.value[i].copy(f.occluders[i]);
    // direção do Sol no referencial da malha (girando com o planeta): nuvens, sombra dos anéis
    _m.copy(this.mesh.matrixWorld).invert();
    u.sunDirLocal.value.copy(f.sunWorld).applyMatrix4(_m).normalize();
    // câmera no mesmo referencial (o corpo é a esfera unitária): o shader traça o raio até ela
    u.camObj.value.copy(f.camWorld).applyMatrix4(_m);
    // envelope ~3 px maior que o disco, para a borda suave caber
    u.proxy.value = 1 + Math.min(1, 3 / Math.max(1, this.pixelRadius * this.displayScale));
    if (this.atmosphere || this.rings) {
      _m.copy(this.orient.matrixWorld).invert();
      const sunLocal = _v.copy(f.sunWorld).applyMatrix4(_m).normalize();
      if (this.atmosphere) {
        const a = this.atmosphere.material.uniforms as AtmosphereUniforms;
        a.sunDirLocal.value.copy(sunLocal);
        a.camLocal.value.copy(f.camWorld).applyMatrix4(_m);
        a.irradiance.value = f.irradiance;
        // de dentro do ar (vista do chão) só as faces de trás existem; o céu escurece no eclipse
        const inside = a.camLocal.value.length() < this.atmosphere.geometry.parameters.radius;
        const side = inside ? THREE.BackSide : THREE.FrontSide;
        if (this.atmosphere.material.side !== side) {
          this.atmosphere.material.side = side;
          this.atmosphere.material.needsUpdate = true;
        }
        a.visibility.value = inside ? f.cameraSunVisibility : 1;
      }
      if (this.rings) {
        const r = this.rings.material.uniforms;
        r.sunDirLocal.value.copy(sunLocal);
        r.camLocal.value.copy(f.camWorld).applyMatrix4(_m);
        r.irradiance.value = f.irradiance;
      }
    }
  }

  /** Pede, troca com esmaecimento e devolve os mapas reais conforme o tamanho na tela. */
  updateTextures(now: number): void {
    const u = this.planetUniforms;
    const spec = this.store?.manifest?.bodies[this.info.id];
    if (!u || !spec || !this.store) return;
    const t = this.tex;
    // (sem a espera, uma falha virava um pedido novo a cada quadro: 60 por segundo)
    if (t.state === "none" && now >= t.retryAt && (this.pixelRadius >= LOAD_PX || this.prefetchRequested)) {
      this.prefetchRequested = false;
      t.state = "loading";
      const gen = ++t.generation;
      const store = this.store;
      // começa no 4k (sobe rápido para a GPU); o 8k só vem se a GPU aguenta e o corpo está grande na tela
      const hi = !spec.map_4k || (store.maxSize >= 8192 && this.bufferRadius > HI_PX);
      const mapFile = hi || !spec.map_4k ? spec.map : spec.map_4k;
      const nightFile = spec.night ? (hi || !spec.night_4k ? spec.night : spec.night_4k) : undefined;
      t.hi = hi;
      t.files = [mapFile];
      t.relief = 0;
      t.night = !!nightFile;
      t.clouds = !!(spec.clouds || (nightFile && spec.clouds_in_night_alpha));
      const jobs: Promise<unknown>[] = [
        store.load(mapFile).then((tex) => {
          if (gen !== t.generation) return;
          u.map.value = tex;
          const ml = spec.mean_linear;
          u.mapGain.value = this.info.id === "earth" || !ml ? 1 : this.albedo / ml;
        }),
      ];
      if (nightFile) {
        t.files.push(nightFile);
        jobs.push(store.load(nightFile).then((tex) => {
          if (gen !== t.generation) return;
          u.nightMap.value = tex;
          if (spec.clouds_in_night_alpha) {
            u.cloudMap.value = tex;
            u.cloudChannel.value.set(0, 0, 0, 1);
          }
        }));
      }
      if (spec.clouds && !spec.clouds_in_night_alpha) {
        t.files.push(spec.clouds);
        jobs.push(store.load(spec.clouds, { srgb: false }).then((tex) => {
          if (gen !== t.generation) return;
          u.cloudMap.value = tex;
          u.cloudChannel.value.set(1, 0, 0, 0);
        }));
      }
      if (spec.relief) {
        const relief = spec.relief;
        t.files.push(relief.file);
        jobs.push(store.load(relief.file, { srgb: false }).then((tex) => {
          if (gen !== t.generation) return;
          u.reliefMap.value = tex;
          t.relief = (RELIEF_GAIN[this.info.id] ?? 1.5) / relief.scale;
        }));
      }
      Promise.all(jobs)
        .then(() => {
          if (gen !== t.generation) return;
          t.state = "ready";
          t.readyAt = performance.now();
        })
        .catch((e) => {
          console.warn(`mapa de ${this.info.name} indisponível`, e);
          if (gen !== t.generation) return;
          t.state = "none";
          t.retryAt = performance.now() + 10_000;
        });
    }
    if (t.state === "ready" && !t.hi && !t.upgrading && now >= t.retryAt && spec.map_4k && this.store.maxSize >= 8192 && this.bufferRadius > HI_PX) {
      this.upgradeTextures(spec);
    }
    if (t.state === "ready") {
      const k = Math.min(1, (now - t.readyAt) / FADE_MS);
      const e = k * k * (3 - 2 * k);
      u.mapMix.value = e;
      u.nightMix.value = t.night ? e : 0;
      u.cloudMix.value = t.clouds ? e : 0;
      u.relief.value = t.relief * e;
    }
    if (this.pixelRadius < RELEASE_PX) {
      if (!t.smallSince) t.smallSince = now;
      else if (now - t.smallSince > RELEASE_MS && t.state !== "none") this.releaseTextures();
    } else {
      t.smallSince = 0;
    }
  }

  /** Troca os mapas 4k pelos 8k sem fade (é a mesma imagem, só mais nítida) e devolve os 4k. */
  private upgradeTextures(spec: NonNullable<TextureManifest["bodies"][string]>): void {
    const u = this.planetUniforms!;
    const store = this.store!;
    const t = this.tex;
    const gen = t.generation;
    const small = [spec.map_4k, spec.night_4k].filter((f): f is string => !!f);
    const files = [spec.map, ...(spec.night ? [spec.night] : [])];
    t.upgrading = true;
    Promise.all(files.map((f) => store.load(f)))
      .then(([map, night]) => {
        if (gen !== t.generation) {
          for (const f of files) if (!t.files.includes(f)) store.release(f);
          return;
        }
        u.map.value = map;
        if (night) {
          u.nightMap.value = night;
          if (spec.clouds_in_night_alpha) u.cloudMap.value = night;
        }
        for (const f of small) store.release(f);
        t.files = [...t.files.filter((f) => !small.includes(f)), ...files];
        t.hi = true;
      })
      .catch((e) => {
        console.warn(`mapa 8k de ${this.info.name} indisponível; fica o 4k`, e);
        t.retryAt = performance.now() + 30_000;
      })
      .finally(() => (t.upgrading = false));
  }

  private releaseTextures(): void {
    const u = this.planetUniforms;
    const spec = this.store?.manifest?.bodies[this.info.id];
    if (!u || !spec || !this.store) return;
    this.tex.generation++;
    this.tex.state = "none";
    u.mapMix.value = 0;
    u.nightMix.value = 0;
    u.cloudMix.value = 0;
    u.relief.value = 0;
    u.map.value = blankTex;
    u.nightMap.value = blankTex;
    u.cloudMap.value = blankTex;
    u.reliefMap.value = levelTex;
    for (const f of this.tex.files) this.store.release(f);
    this.tex.files = [];
    this.tex.hi = false;
  }

  /** Pede os mapas já (antes de o corpo crescer na tela), p.ex. no início de um voo até ele. */
  prefetch(): void {
    this.prefetchRequested = true;
    this.tex.smallSince = 0;
  }

  /** true durante o esmaecimento da cor média para o mapa (o laço precisa continuar desenhando). */
  get fading(): boolean {
    return this.tex.state === "ready" && performance.now() - this.tex.readyAt < FADE_MS;
  }

  get textureState(): "none" | "loading" | "ready" {
    return this.tex.state;
  }

  /**
   * Escreve a elipse osculadora (km eclípticos, relativa ao corpo central) direto no buffer.
   * O primeiro ponto é a posição atual; os seguintes avançam no sentido do movimento,
   * então o fim da linha é o rastro logo atrás do corpo.
   */
  setOrbit(r: Vec3, v: Vec3, mu: number): void {
    const arr = this.orbitPositions;
    if (!arr || !this.orbitLine) return;
    if (!writeOrbit(r, v, mu, arr, ORBIT_SEGMENTS)) {
      this.orbitLine.visible = false;
      return;
    }
    this.orbitBuffer!.needsUpdate = true;
  }

  setOrbitOpacity(opacity: number): void {
    if (this.orbitLine) (this.orbitLine.material as THREE.ShaderMaterial).uniforms.opacity.value = opacity;
  }
}

/**
 * Linha de órbita com rastro: forte logo atrás do corpo, sumindo para trás.
 *
 * Desenhada como fita de ~1,6 px com 1 px de borda suave (cobertura analítica), então fica lisa
 * mesmo sem MSAA. Segmentos que cruzam o plano próximo são aparados como no LineMaterial do three.js.
 */
function orbitMaterial(color: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      color: { value: new THREE.Color(color) },
      opacity: { value: 0.6 },
      resolution: ORBIT_RESOLUTION,
      width: { value: 1.6 },
    },
    defines: { SEGMENTS: ORBIT_SEGMENTS.toFixed(1) },
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      attribute vec3 instanceStart;
      attribute vec3 instanceEnd;
      uniform vec2 resolution;
      uniform float width;
      varying float vPhase;
      varying float vAcross;  // distância ao eixo da fita, em px
      void trimSegment(const in vec4 start, inout vec4 end) {
        float a = projectionMatrix[2][2];
        float b = projectionMatrix[3][2];
        float nearEstimate = -0.5 * b / a;
        float alpha = (nearEstimate - start.z) / (end.z - start.z);
        end.xyz = mix(start.xyz, end.xyz, alpha);
      }
      void main() {
        vPhase = (float(gl_InstanceID) + position.x) / SEGMENTS;
        vec4 s = modelViewMatrix * vec4(instanceStart, 1.0);
        vec4 e = modelViewMatrix * vec4(instanceEnd, 1.0);
        if (s.z >= 0.0 && e.z >= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }  // atrás da câmera
        if (s.z < 0.0 && e.z >= 0.0) trimSegment(s, e);
        else if (e.z < 0.0 && s.z >= 0.0) trimSegment(e, s);
        vec4 cs = projectionMatrix * s;
        vec4 ce = projectionMatrix * e;
        vec2 ss = cs.xy / cs.w * 0.5 * resolution;
        vec2 se = ce.xy / ce.w * 0.5 * resolution;
        vec2 dir = se - ss;
        dir = dot(dir, dir) > 1e-12 ? normalize(dir) : vec2(1.0, 0.0);
        vec2 nrm = vec2(-dir.y, dir.x);
        float hw = width * 0.5 + 1.0;  // meia largura + 1 px de degradê ("half" é reservado em GLSL)
        vAcross = position.y * hw;
        vec4 clip = position.x < 0.5 ? cs : ce;
        clip.xy += nrm * vAcross / (0.5 * resolution) * clip.w;
        gl_Position = clip;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <logdepthbuf_pars_fragment>
      uniform vec3 color;
      uniform float opacity;
      uniform float width;
      varying float vPhase;
      varying float vAcross;
      void main() {
        #include <logdepthbuf_fragment>
        float cover = clamp(width * 0.5 + 0.5 - abs(vAcross), 0.0, 1.0);
        float a = opacity * (0.1 + 0.9 * pow(vPhase, 2.4)) * cover;
        if (a <= 0.0) discard;
        gl_FragColor = vec4(color, a);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/** Elipse osculadora a partir de (r, v), sem alocar: devolve false se a órbita não é fechada. */
function writeOrbit(r: Vec3, v: Vec3, mu: number, out: Float32Array, segments: number): boolean {
  const rm = Math.hypot(r[0], r[1], r[2]);
  const v2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const rv = r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
  const hx = r[1] * v[2] - r[2] * v[1], hy = r[2] * v[0] - r[0] * v[2], hz = r[0] * v[1] - r[1] * v[0];
  const hm = Math.hypot(hx, hy, hz);
  const k = v2 - mu / rm;
  const ex = (r[0] * k - v[0] * rv) / mu, ey = (r[1] * k - v[1] * rv) / mu, ez = (r[2] * k - v[2] * rv) / mu;
  const e = Math.hypot(ex, ey, ez);
  const a = -mu / (2 * (v2 / 2 - mu / rm));
  if (!(e < 1) || !(a > 0) || hm === 0) return false;
  // base perifocal: P para o periapse, Q a 90° no sentido do movimento
  let px: number, py: number, pz: number;
  if (e > 1e-8) { px = ex / e; py = ey / e; pz = ez / e; } else { px = r[0] / rm; py = r[1] / rm; pz = r[2] / rm; }
  const wx = hx / hm, wy = hy / hm, wz = hz / hm;
  const qx = wy * pz - wz * py, qy = wz * px - wx * pz, qz = wx * py - wy * px;
  const b = a * Math.sqrt(1 - e * e);
  // anomalia excêntrica atual a partir da posição
  const xr = r[0] * px + r[1] * py + r[2] * pz;
  const yr = r[0] * qx + r[1] * qy + r[2] * qz;
  const E0 = Math.atan2(yr / b, xr / a + e);
  for (let j = 0; j <= segments; j++) {
    const E = E0 + (2 * Math.PI * j) / segments;
    const x = a * (Math.cos(E) - e);
    const y = b * Math.sin(E);
    out[j * 3] = px * x + qx * y;
    out[j * 3 + 1] = py * x + qy * y;
    out[j * 3 + 2] = pz * x + qz * y;
  }
  return true;
}

