import * as THREE from "three";
import type { Vec3 } from "../physics/vec3";

/**
 * Eclíptico J2000 (z = norte da eclíptica) → cena Three.js (y para cima).
 * (x, y, z) → (x, z, −y) é uma rotação própria, então a orientação se mantém.
 * Unidade da cena: 1 km. Tudo é desenhado relativo a uma "origem flutuante"
 * (o corpo em foco), para não perder precisão com distâncias de bilhões de km.
 */
export function eclToScene(v: ArrayLike<number>, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(v[0], v[2], -v[1]);
}

export function relScene(p: ArrayLike<number>, origin: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(p[0] - origin[0], p[2] - origin[2], -(p[1] - origin[1]));
}
