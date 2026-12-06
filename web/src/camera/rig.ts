/**
 * Câmera de cinema.
 *
 * - Voos entre corpos pela trajetória ótima de van Wijk & Nuij (2003): afasta, viaja e aproxima
 *   com velocidade de percepção constante (ρ ≈ √2). Serve de Terra→Lua (384 mil km) a Sol→Plutão.
 * - As duas pontas são "vivas": o voo acompanha os corpos, que continuam se movendo.
 * - Enquadramento com "ângulo bonito": o Sol de lado (~55°) e um pouco de cima, para o
 *   terminador aparecer.
 * - Tomadas de telescópio: a câmera fica num corpo (ou num ponto da superfície dele) e olha para
 *   outro com campo estreito: trânsitos, conjunções, um eclipse visto do chão.
 */
import * as THREE from "three";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Vec3 } from "../physics/vec3";

const RHO = 1.42;
const DEG = Math.PI / 180;
export const UP = new THREE.Vector3(0, 1, 0);
const ORIGIN = new THREE.Vector3();

export interface Site {
  lat: number; // graus
  lon: number; // graus, leste positivo
  alt: number; // km acima da superfície
}

export interface Shot {
  focus: string; // corpo na origem (centro da tomada)
  view?: { toward?: string; az?: number; el?: number }; // direção da câmera: rumo a um corpo, girada/levantada (graus)
  distance?: number; // km do centro do foco
  radii?: number; // ou em raios do foco
  fov?: number; // graus (vertical)
  lookAt?: string; // telescópio: olha para este corpo
  site?: Site; // telescópio no chão do corpo em foco
  duration?: number; // s
}

export interface RigWorld {
  position(id: string): Vec3; // eclíptico, km (float64)
  radius(id: string): number; // raio equatorial, km
  frameRadius(id: string): number; // raio de enquadramento (inclui anéis)
  /** Ponto da superfície relativo ao centro, na orientação da cena (o corpo já girado). */
  site(id: string, site: Site, out: THREE.Vector3): THREE.Vector3;
  /** Polo do plano dos anéis (cena), ou null se o corpo não tem anéis. */
  ringPole(id: string, out: THREE.Vector3): THREE.Vector3 | null;
}

interface Flight {
  shot: Shot;
  startId: string | null;
  startPoint: Vec3;
  dir0: THREE.Vector3;
  w0: number;
  fov0: number;
  q0: THREE.Quaternion;
  startLooksAtCenter: boolean;
  w1: number;
  fov1: number;
  u1: number;
  r0: number;
  S: number;
  zoomOnly: boolean;
  duration: number; // ms
  t0: number;
}

const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, x)));
const ramp = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _s = new THREE.Vector3();
const _d = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();

/** Direção (unitária, na cena) de `from` para `to`, dados em eclíptico. */
function dirBetween(from: Vec3, to: Vec3, out: THREE.Vector3): THREE.Vector3 {
  return out.set(to[0] - from[0], to[2] - from[2], -(to[1] - from[1])).normalize();
}

function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const th = Math.acos(Math.min(1, Math.max(-1, a.dot(b))));
  if (th < 1e-4) return out.copy(a).lerp(b, t).normalize();
  if (Math.PI - th < 1e-3) {
    const axis = _d.crossVectors(a, UP);
    if (axis.lengthSq() < 1e-8) axis.set(1, 0, 0);
    return out.copy(a).applyAxisAngle(axis.normalize(), th * t);
  }
  const s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return out.set(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb).normalize();
}

function lookQuat(pos: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3, out: THREE.Quaternion): THREE.Quaternion {
  _m.lookAt(pos, target, up);
  return out.setFromRotationMatrix(_m);
}

export class CameraRig {
  mode: "free" | "flight" | "telescope" = "free";
  focusId = "sun";
  shot: Shot = { focus: "sun" };
  baseFov = 40;
  origin: Vec3 = [0, 0, 0];
  onArrive: ((shot: Shot) => void) | null = null;
  private flight: Flight | null = null;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly controls: OrbitControls,
    private readonly world: RigWorld,
  ) {}

  get flying(): boolean {
    return this.mode === "flight";
  }

  get progress(): number {
    const f = this.flight;
    return f ? Math.min(1, (performance.now() - f.t0) / f.duration) : 1;
  }

  /** Destino do voo atual (ou o foco). */
  get targetId(): string {
    return this.flight?.shot.focus ?? this.focusId;
  }

  /** O corpo que a câmera está "fotografando": a exposição é medida nele. */
  get subjectId(): string {
    const f = this.flight;
    if (f) return this.progress < 0.5 && f.startId ? f.startId : f.shot.lookAt ?? f.shot.focus;
    return this.mode === "telescope" ? this.shot.lookAt ?? this.focusId : this.focusId;
  }

  framingDistance(id: string, fovDeg = this.baseFov, fill = 0.55): number {
    return this.world.frameRadius(id) / Math.sin((fill * fovDeg * DEG) / 2);
  }

  /** Direção da câmera em relação ao corpo em foco, ao fim da tomada (posições de agora). */
  endDir(shot: Shot, out: THREE.Vector3): THREE.Vector3 {
    if (shot.site) return this.world.site(shot.focus, shot.site, out).normalize();
    const p = this.world.position(shot.focus);
    if (shot.lookAt) return dirBetween(p, this.world.position(shot.lookAt), out);
    const v = shot.view ?? {};
    const toward = v.toward ?? (shot.focus === "sun" ? "earth" : "sun");
    const az = (v.az ?? (v.toward ? 0 : 55)) * DEG;
    const el = (v.el ?? (v.toward ? 0 : 18)) * DEG;
    dirBetween(p, this.world.position(toward), out);
    const e0 = Math.asin(Math.min(1, Math.max(-1, out.y)));
    const h = _c.set(out.x, 0, out.z);
    if (h.lengthSq() < 1e-12) h.set(1, 0, 0);
    h.normalize().applyAxisAngle(UP, az);
    const e = Math.min(85 * DEG, Math.max(-85 * DEG, e0 + el));
    out.copy(h).multiplyScalar(Math.cos(e)).addScaledVector(UP, Math.sin(e));
    // anéis: a tomada "bonita" fica pelo menos 20° acima da face iluminada (senão, em anos de
    // cruzamento do plano, os anéis viram um risco)
    const n = shot.view?.el === undefined ? this.world.ringPole(shot.focus, _n) : null;
    if (n) {
      const sun = dirBetween(p, this.world.position("sun"), _s);
      const side = Math.sign(sun.dot(n)) || 1;
      const b = Math.asin(Math.min(1, Math.max(-1, out.dot(n))));
      const want = side * Math.max(20 * DEG, Math.min(60 * DEG, Math.abs(b)));
      const flat = out.addScaledVector(n, -out.dot(n));
      if (flat.lengthSq() < 1e-12) flat.copy(h);
      flat.normalize().multiplyScalar(Math.cos(want)).addScaledVector(n, Math.sin(want));
    }
    return out;
  }

  endDistance(shot: Shot): number {
    if (shot.distance) return shot.distance;
    if (shot.site) return this.world.site(shot.focus, shot.site, _c).length();
    const r = this.world.radius(shot.focus);
    if (shot.radii) return shot.radii * r;
    if (shot.lookAt) return 1.6 * r;
    return this.framingDistance(shot.focus, shot.fov ?? this.baseFov);
  }

  /** Voo cinematográfico até a tomada. */
  flyTo(shot: Shot, now = performance.now()): void {
    const cam = this.camera;
    const startId = this.mode === "flight" ? null : this.focusId;
    const startPoint: Vec3 = [this.origin[0], this.origin[1], this.origin[2]];
    const w0 = Math.max(cam.position.length(), 1e-6);
    const dir0 = cam.position.clone().divideScalar(w0);
    const c1 = this.world.position(shot.focus);
    const u1 = Math.hypot(c1[0] - startPoint[0], c1[1] - startPoint[1], c1[2] - startPoint[2]);
    const w1 = this.endDistance(shot);
    let r0 = 0, S: number;
    const zoomOnly = u1 < 1e-6 * Math.max(w0, w1);
    if (zoomOnly) {
      S = Math.abs(Math.log(w1 / w0)) / RHO;
    } else {
      const rho2 = RHO * RHO, rho4 = rho2 * rho2;
      const b0 = (w1 * w1 - w0 * w0 + rho4 * u1 * u1) / (2 * w0 * rho2 * u1);
      const b1 = (w1 * w1 - w0 * w0 - rho4 * u1 * u1) / (2 * w1 * rho2 * u1);
      r0 = -Math.asinh(b0);
      S = (-Math.asinh(b1) - r0) / RHO;
    }
    const telescope = !!(shot.lookAt || shot.site);
    const seconds = shot.duration ?? Math.min(8, Math.max(2.5, S * 0.9)) + (telescope ? 1.8 : 0);
    const startLooksAtCenter = this.mode !== "telescope" && lookQuat(cam.position, ORIGIN, UP, _q1).angleTo(cam.quaternion) < 0.02;
    this.flight = {
      shot, startId, startPoint, dir0, w0, fov0: cam.fov, q0: cam.quaternion.clone(), startLooksAtCenter,
      w1, fov1: shot.fov ?? this.baseFov, u1, r0, S, zoomOnly, duration: seconds * 1000, t0: now,
    };
    this.mode = "flight";
    this.controls.enabled = false;
    this.controls.autoRotate = false;
  }

  /** Vai direto para a tomada, sem voo. */
  jumpTo(shot: Shot): void {
    this.flight = null;
    this.arrive(shot);
  }

  /** Termina o voo atual na hora. */
  finish(): void {
    if (this.flight) {
      const shot = this.flight.shot;
      this.flight = null;
      this.arrive(shot);
    }
  }

  /** Posiciona a câmera para este quadro; devolve a origem flutuante (eclíptico, km). */
  update(now: number): Vec3 {
    if (this.mode === "free") {
      this.origin = this.world.position(this.focusId);
      return this.origin;
    }
    if (this.mode === "telescope") {
      this.origin = this.world.position(this.focusId);
      this.placeTelescope(this.shot);
      return this.origin;
    }
    const f = this.flight!;
    const cam = this.camera;
    const tau = Math.min(1, (now - f.t0) / f.duration);
    const e = ease(tau);
    const s = e * f.S;
    let frac: number, w: number;
    if (f.S < 1e-9) {
      frac = e;
      w = f.w0 + (f.w1 - f.w0) * e;
    } else if (f.zoomOnly) {
      frac = e;
      w = f.w0 * Math.exp(Math.sign(f.w1 - f.w0) * RHO * s);
    } else {
      const rho2 = RHO * RHO;
      frac = ((f.w0 / rho2) * Math.sinh(RHO * s)) / Math.cosh(RHO * s + f.r0) / f.u1;
      w = (f.w0 * Math.cosh(f.r0)) / Math.cosh(RHO * s + f.r0);
    }
    const c0 = f.startId ? this.world.position(f.startId) : f.startPoint;
    const c1 = this.world.position(f.shot.focus);
    this.origin = [c0[0] + (c1[0] - c0[0]) * frac, c0[1] + (c1[1] - c0[1]) * frac, c0[2] + (c1[2] - c0[2]) * frac];
    const dir = slerpDir(f.dir0, this.endDir(f.shot, _b), e, _a);
    cam.position.copy(dir).multiplyScalar(w);

    // orientação: olha para o centro do voo; no fim de uma tomada de telescópio, vira para o alvo
    let q = lookQuat(cam.position, ORIGIN, UP, _q1);
    if (!f.startLooksAtCenter && tau < 0.3) q = _q2.copy(f.q0).slerp(q, ramp(0, 0.3, tau));
    const telescope = !!(f.shot.lookAt || f.shot.site);
    const turn = telescope ? ramp(0.5, 1, tau) : 0;
    if (turn > 0) {
      const target = f.shot.lookAt ? this.sceneOf(f.shot.lookAt, _c) : _c.set(0, 0, 0);
      const up = f.shot.site ? _d.copy(cam.position).normalize().lerp(UP, 1 - turn).normalize() : UP;
      q = _q2.copy(q).slerp(lookQuat(cam.position, target, up, _q3), turn);
    }
    cam.quaternion.copy(q);
    const kf = telescope ? turn : e;
    cam.fov = Math.exp(Math.log(f.fov0) + (Math.log(f.fov1) - Math.log(f.fov0)) * kf);
    cam.updateProjectionMatrix();
    if (tau >= 1) {
      this.flight = null;
      this.arrive(f.shot);
    }
    return this.origin;
  }

  private sceneOf(id: string, out: THREE.Vector3): THREE.Vector3 {
    const p = this.world.position(id), o = this.origin;
    return out.set(p[0] - o[0], p[2] - o[2], -(p[1] - o[1]));
  }

  private placeTelescope(shot: Shot): void {
    const cam = this.camera;
    if (shot.site) this.world.site(shot.focus, shot.site, cam.position);
    else cam.position.copy(this.endDir(shot, _a)).multiplyScalar(this.endDistance(shot));
    const target = shot.lookAt ? this.sceneOf(shot.lookAt, _c) : _c.set(0, 0, 0);
    cam.up.copy(shot.site ? _d.copy(cam.position).normalize() : UP);
    cam.lookAt(target);
    const fov = shot.fov ?? this.baseFov;
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }

  private arrive(shot: Shot): void {
    this.shot = shot;
    this.focusId = shot.focus;
    this.origin = this.world.position(shot.focus);
    const cam = this.camera;
    if (shot.lookAt || shot.site) {
      this.mode = "telescope";
      this.controls.enabled = false;
      this.placeTelescope(shot);
    } else {
      this.mode = "free";
      cam.up.copy(UP);
      cam.position.copy(this.endDir(shot, _a)).multiplyScalar(this.endDistance(shot));
      cam.fov = shot.fov ?? this.baseFov;
      cam.updateProjectionMatrix();
      this.controls.target.set(0, 0, 0);
      this.controls.minDistance = this.world.radius(shot.focus) * 1.06;
      this.controls.enabled = true;
      this.controls.update();
    }
    this.onArrive?.(shot);
  }
}
