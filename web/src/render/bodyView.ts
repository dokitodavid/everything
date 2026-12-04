/** Representação visual de um corpo: esfera orientada pelo polo IAU, rótulo e órbita. */
import * as THREE from "three";
import type { BodyInfo } from "../api";
import type { Vec3 } from "../physics/vec3";
import { eclToScene } from "./coords";
import { makeGlowTexture, makeSaturnRingTexture } from "./textures";

const J2000_JD = 2451545.0;
const UNIX_EPOCH_JD = 2440587.5;
const ORBIT_SEGMENTS = 360;
const MIN_PIXELS = 2.5; // raio mínimo na tela para o corpo não sumir

export class BodyView {
  readonly group = new THREE.Group(); // posição relativa à origem flutuante
  readonly orient = new THREE.Group(); // eixo do polo; escala = raio exibido
  readonly spin = new THREE.Group(); // rotação diária em torno do polo
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  readonly label: HTMLDivElement;
  readonly orbitLine: THREE.Line | null = null;
  readonly state = new Float64Array(6); // eclíptico J2000, km e km/s
  hasState = false;
  displayRadius: number;
  private glow: THREE.Sprite | null = null;

  constructor(readonly info: BodyInfo, labelLayer: HTMLElement, onSelect: (id: string) => void) {
    this.displayRadius = info.radius_km;
    const isSun = info.kind === "star";
    this.material = isSun
      ? new THREE.MeshBasicMaterial({ color: info.color })
      : new THREE.MeshStandardMaterial({ color: info.color, roughness: 1, metalness: 0 });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), this.material);
    this.mesh.userData.bodyId = info.id;
    this.spin.add(this.mesh);
    this.orient.add(this.spin);
    this.group.add(this.orient);

    // eixo de rotação: X = nó ascendente do equador (origem do meridiano), Y = polo norte
    const x = eclToScene(info.node_ecl).normalize();
    const y = eclToScene(info.pole_ecl).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    this.orient.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));

    if (isSun) {
      this.glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: makeGlowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
      }));
      this.group.add(this.glow);
    }
    if (info.id === "saturn") this.orient.add(makeSaturnRings(info.radius_km));

    if (info.parent) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.BufferAttribute(new Float32Array((ORBIT_SEGMENTS + 1) * 3), 3));
      const mat = new THREE.LineBasicMaterial({ color: info.color, transparent: true, opacity: 0.5, depthWrite: false });
      this.orbitLine = new THREE.Line(geom, mat);
      this.orbitLine.frustumCulled = false;
      this.orbitLine.visible = false;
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

  setTexture(tex: THREE.Texture): void {
    this.material.map = tex;
    this.material.color.set(0xffffff);
    this.material.needsUpdate = true;
  }

  /** Rotação própria: W = W0 + Ẇ·d (IAU), d = dias desde J2000. */
  updateRotation(unixSeconds: number): void {
    const d = unixSeconds / 86_400 + UNIX_EPOCH_JD - J2000_JD;
    const w = (this.info.w0_deg + this.info.wdot_deg_per_day * d) % 360;
    this.spin.rotation.y = THREE.MathUtils.degToRad(w);
  }

  /** Mantém o corpo visível como um ponto de alguns pixels quando está longe. */
  updateScale(camera: THREE.PerspectiveCamera, viewportHeight: number): number {
    const dist = camera.position.distanceTo(this.group.position);
    const kmPerPixel = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / viewportHeight;
    this.displayRadius = Math.max(this.info.radius_km, MIN_PIXELS * kmPerPixel);
    this.orient.scale.setScalar(this.displayRadius);
    if (this.glow) this.glow.scale.setScalar(Math.max(this.info.radius_km * 7, 90 * kmPerPixel));
    return kmPerPixel;
  }

  /** Escreve a elipse osculadora (pontos relativos ao corpo central, km eclípticos). */
  setOrbit(points: Vec3[]): void {
    if (!this.orbitLine) return;
    const attr = this.orbitLine.geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    if (points.length !== ORBIT_SEGMENTS + 1) {
      this.orbitLine.visible = false;
      return;
    }
    for (let k = 0; k < points.length; k++) {
      const p = points[k];
      arr[k * 3] = p[0];
      arr[k * 3 + 1] = p[2];
      arr[k * 3 + 2] = -p[1];
    }
    attr.needsUpdate = true;
  }
}

export const ORBIT_POINTS = ORBIT_SEGMENTS;

function makeSaturnRings(radiusKm: number): THREE.Mesh {
  const inner = 74_658, outer = 136_775;
  const geom = new THREE.RingGeometry(inner / radiusKm, outer / radiusKm, 256, 1);
  // UV radial: u = 0 na borda interna, 1 na externa
  const pos = geom.getAttribute("position");
  const uv = geom.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i)) * radiusKm;
    uv.setXY(i, (r - inner) / (outer - inner), 0.5);
  }
  geom.rotateX(-Math.PI / 2); // plano do anel = equador (normal ao longo do polo, +Y)
  const mat = new THREE.MeshStandardMaterial({
    map: makeSaturnRingTexture(inner, outer),
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    roughness: 1,
    metalness: 0,
  });
  return new THREE.Mesh(geom, mat);
}
