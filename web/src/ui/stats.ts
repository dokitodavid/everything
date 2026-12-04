/** Estatísticas físicas do corpo em foco, calculadas ao vivo a partir das efemérides. */
import { stateToElements } from "../physics/kepler";
import { dot, norm, normalize, sub } from "../physics/vec3";
import type { BodyView } from "../render/bodyView";
import type { GhostSim } from "../sim/ghost";

export const AU_KM = 149_597_870.7;
const C_KM_S = 299_792.458;
const EARTH_MASS = 5.9722e24;
const EARTH_RADIUS = 6371.0084;
const DEG = 180 / Math.PI;

const nf = (d: number) => new Intl.NumberFormat("pt-BR", { maximumFractionDigits: d, minimumFractionDigits: 0 });
export const fmt = (x: number, d = 2) => nf(d).format(x);

export function fmtSci(x: number, d = 3): string {
  const exp = Math.floor(Math.log10(Math.abs(x)));
  return `${fmt(x / 10 ** exp, d)} × 10${String(exp).replace(/./g, (c) => "⁰¹²³⁴⁵⁶⁷⁸⁹⁻"["0123456789-".indexOf(c)])}`;
}

export function fmtDistance(km: number): string {
  if (km < 1e7) return `${fmt(km, 0)} km`;
  return `${fmt(km / AU_KM, 4)} UA  (${fmtSci(km, 3)} km)`;
}

export function fmtDuration(s: number): string {
  const a = Math.abs(s);
  if (a < 120) return `${fmt(a, 1)} s`;
  if (a < 7200) return `${fmt(a / 60, 1)} min`;
  if (a < 3 * 86_400) return `${fmt(a / 3600, 2)} h`;
  if (a < 2 * 365.25 * 86_400) return `${fmt(a / 86_400, 2)} dias`;
  return `${fmt(a / (365.25 * 86_400), 2)} anos`;
}

export type Row = [string, string] | ["section", string];

const dateFmt = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

/** Comparação do integrador C++ (fantasma) com o JPL para o corpo em foco. */
export function ghostRows(view: BodyView, ghost: GhostSim, index: number): Row[] {
  const err = norm(sub(ghost.position(index), view.position));
  const rows: Row[] = [
    ["section", "Integrador C++ × JPL"],
    ["Física", ghost.relativity ? "Newton + relatividade (1PN)" : "só Newton"],
    ["Método", "Yoshida 4ª ordem, passo ≤ 1 h"],
    ["Integrando desde", `${dateFmt.format(new Date(ghost.t0 * 1000))}`],
    ["Tempo integrado", fmtDuration(ghost.t - ghost.t0)],
    ["Erro de posição", `${fmt(err, err < 10 ? 2 : 0)} km  (${fmt(err / view.info.radius_km, 3)} raios)`],
    ["Deriva de energia |ΔE/E|", ghost.energyDrift > 0 ? fmtSci(ghost.energyDrift, 2) : "0"],
  ];
  return rows;
}

export function bodyStats(view: BodyView, views: Map<string, BodyView>): Row[] {
  const b = view.info;
  const rows: Row[] = [];
  const kindName = { star: "Estrela", planet: "Planeta", dwarf: "Planeta anão", moon: "Satélite natural" }[b.kind];
  rows.push(["Tipo", kindName]);

  rows.push(["section", "Física"]);
  rows.push(["Raio médio", `${fmt(b.radius_km, 1)} km  (${fmt(b.radius_km / EARTH_RADIUS, 3)} R⊕)`]);
  rows.push(["Massa", `${fmtSci(b.mass_kg)} kg  (${fmt(b.mass_kg / EARTH_MASS, b.mass_kg > EARTH_MASS * 1e3 ? 0 : 4)} M⊕)`]);
  rows.push(["Gravidade na superfície", `${fmt((b.gm_km3_s2 / b.radius_km ** 2) * 1000, 2)} m/s²`]);
  rows.push(["Velocidade de escape", `${fmt(Math.sqrt((2 * b.gm_km3_s2) / b.radius_km), 2)} km/s`]);
  const rot = b.rotation_period_h * 3600;
  rows.push(["Período de rotação", `${fmtDuration(rot)}${rot < 0 ? " (retrógrada)" : ""}`]);

  if (!view.hasState) return rows;
  const sun = views.get("sun")!;
  const earth = views.get("earth")!;
  const r = view.position;

  rows.push(["section", "Posição agora"]);
  if (b.id === "sun") {
    rows.push(["Distância ao baricentro", `${fmt(norm(r), 0)} km  (${fmt(norm(r) / b.radius_km, 2)} R☉)`]);
    rows.push(["Velocidade em torno do baricentro", `${fmt(norm(view.velocity) * 1000, 1)} m/s`]);
  } else {
    rows.push(["Distância ao Sol", fmtDistance(norm(sub(r, sun.position)))]);
  }
  if (b.id !== "earth") {
    const dE = norm(sub(r, earth.position));
    rows.push(["Distância à Terra", fmtDistance(dE)]);
    rows.push(["Tempo-luz desde a Terra", fmtDuration(dE / C_KM_S)]);
  }

  const parent = b.parent ? views.get(b.parent) : undefined;
  const poleEcl = normalize(b.pole_ecl);
  if (parent?.hasState) {
    const rr = sub(r, parent.position);
    const vr = sub(view.velocity, parent.velocity);
    const mu = parent.info.gm_km3_s2 + b.gm_km3_s2;
    const el = stateToElements(rr, vr, mu);
    const around = parent.info.id === "sun" ? "Sol" : parent.info.name;
    const [peri, apo] = parent.info.id === "sun" ? ["Periélio", "Afélio"] : parent.info.id === "earth" ? ["Perigeu", "Apogeu"] : ["Periapse", "Apoapse"];
    rows.push(["Velocidade orbital", `${fmt(norm(vr), 3)} km/s`]);

    rows.push(["section", `Órbita osculadora (em torno do ${around})`]);
    rows.push(["Semieixo maior", fmtDistance(el.a)]);
    rows.push(["Excentricidade", fmt(el.e, 5)]);
    rows.push(["Inclinação (eclíptica)", `${fmt(el.i * DEG, 3)}°`]);
    rows.push(["Período orbital", fmtDuration(el.period)]);
    rows.push([peri, fmtDistance(el.periapsis)]);
    rows.push([apo, fmtDistance(el.apoapsis)]);
    rows.push(["Anomalia verdadeira", `${fmt(el.nu * DEG, 2)}°`]);
    // obliquidade: ângulo entre o eixo de rotação e a normal da órbita
    const obliq = Math.acos(Math.max(-1, Math.min(1, dot(poleEcl, normalize(el.h))))) * DEG;
    rows.push(["Inclinação do eixo", `${fmt(obliq, 2)}°`]);
  } else if (b.id === "sun") {
    rows.push(["Inclinação do eixo (eclíptica)", `${fmt(Math.acos(poleEcl[2]) * DEG, 2)}°`]);
  }
  return rows;
}
