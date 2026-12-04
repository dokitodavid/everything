/**
 * Mecânica orbital de dois corpos.
 *
 * A partir de um estado (r, v) e do parâmetro gravitacional μ = G(M+m), calcula
 * os elementos orbitais "osculadores": a órbita de Kepler que o corpo seguiria se
 * todas as outras forças sumissem naquele instante.
 */
import { Vec3, cross, dot, norm, scale, sub, normalize } from "./vec3";

export interface OrbitalElements {
  a: number; // semieixo maior (km); negativo se hiperbólica
  e: number; // excentricidade
  i: number; // inclinação (rad) em relação à eclíptica
  raan: number; // longitude do nó ascendente (rad)
  argp: number; // argumento do periapsis (rad)
  nu: number; // anomalia verdadeira (rad)
  period: number; // período (s); NaN se não ligada
  periapsis: number; // km
  apoapsis: number; // km; Infinity se não ligada
  h: Vec3; // momento angular específico
  eVec: Vec3; // vetor excentricidade (aponta para o periapsis)
}

const TAU = Math.PI * 2;
const wrap = (x: number) => ((x % TAU) + TAU) % TAU;

export function stateToElements(r: Vec3, v: Vec3, mu: number): OrbitalElements {
  const rm = norm(r);
  const vm = norm(v);
  const h = cross(r, v);
  const hm = norm(h);
  const rv = dot(r, v);
  const eVec = scale(sub(scale(r, vm * vm - mu / rm), scale(v, rv)), 1 / mu);
  const e = norm(eVec);
  const energy = (vm * vm) / 2 - mu / rm;
  const a = -mu / (2 * energy);
  const i = Math.acos(Math.max(-1, Math.min(1, h[2] / hm)));

  const n: Vec3 = [-h[1], h[0], 0]; // linha dos nodos
  const nm = norm(n);
  const raan = nm > 1e-12 ? wrap(Math.atan2(n[1], n[0])) : 0;

  let argp = 0;
  if (nm > 1e-12 && e > 1e-10) {
    argp = Math.acos(Math.max(-1, Math.min(1, dot(n, eVec) / (nm * e))));
    if (eVec[2] < 0) argp = TAU - argp;
  }
  let nu = 0;
  if (e > 1e-10) {
    nu = Math.acos(Math.max(-1, Math.min(1, dot(eVec, r) / (e * rm))));
    if (rv < 0) nu = TAU - nu;
  }

  const bound = e < 1;
  return {
    a, e, i, raan, argp, nu,
    period: bound ? TAU * Math.sqrt((a * a * a) / mu) : NaN,
    periapsis: (hm * hm) / mu / (1 + e),
    apoapsis: bound ? a * (1 + e) : Infinity,
    h, eVec,
  };
}

/**
 * Pontos da elipse osculadora, relativos ao corpo central, em km (eclíptico).
 * O primeiro ponto coincide com a posição atual do corpo, para a linha passar
 * exatamente por ele mesmo com zoom alto.
 */
export function orbitPolyline(r: Vec3, v: Vec3, mu: number, segments: number): Vec3[] {
  const el = stateToElements(r, v, mu);
  if (!(el.e < 1)) return [];
  const W = normalize(el.h);
  const P = el.e > 1e-8 ? normalize(el.eVec) : normalize(r);
  const Q = cross(W, P);
  const a = el.a;
  const b = a * Math.sqrt(1 - el.e * el.e);
  // anomalia excêntrica atual
  const cosE = (el.e + Math.cos(el.nu)) / (1 + el.e * Math.cos(el.nu));
  let E0 = Math.acos(Math.max(-1, Math.min(1, cosE)));
  if (el.nu > Math.PI) E0 = TAU - E0;

  const pts: Vec3[] = [];
  for (let k = 0; k <= segments; k++) {
    const E = E0 + (TAU * k) / segments;
    const x = a * (Math.cos(E) - el.e);
    const y = b * Math.sin(E);
    pts.push([P[0] * x + Q[0] * y, P[1] * x + Q[1] * y, P[2] * x + Q[2] * y]);
  }
  return pts;
}
