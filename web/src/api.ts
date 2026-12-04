/** Cliente da API Python (servida via proxy do Vite em /api). */
import type { Vec3 } from "./physics/vec3";

export interface BodyInfo {
  id: string;
  name: string;
  kind: "star" | "planet" | "dwarf" | "moon";
  naif: number;
  parent: string | null;
  radius_km: number;
  gm_km3_s2: number;
  mass_kg: number;
  rotation_period_h: number;
  w0_deg: number;
  wdot_deg_per_day: number;
  pole_ecl: Vec3;
  node_ecl: Vec3;
  color: string;
  note: string;
}

export interface Catalog {
  frame: string;
  ephemeris: string;
  coverage: { start_unix: number; end_unix: number };
  bodies: BodyInfo[];
}

export interface StarCatalog {
  source: string;
  count: number;
  hip: number[];
  x: number[];
  y: number[];
  z: number[];
  mag: number[];
  bv: number[];
  names: Record<string, string>;
}

export interface EphemerisChunk {
  start: number; // unix s
  step: number; // s
  count: number;
  bodies: string[];
  data: Float64Array; // [corpo][amostra][6]
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

export const fetchCatalog = () => getJson<Catalog>("/api/catalog");
export const fetchBrightStars = () => getJson<StarCatalog>("/api/stars/bright");

export async function fetchEphemeris(start: number, step: number, count: number): Promise<EphemerisChunk> {
  const q = new URLSearchParams({ start: start.toFixed(3), step: step.toFixed(3), count: String(count) });
  const r = await fetch(`/api/ephemeris?${q}`);
  if (!r.ok) throw new Error(`efeméride: HTTP ${r.status} ${await r.text()}`);
  const buf = await r.arrayBuffer();
  return {
    start: Number(r.headers.get("X-Start")),
    step: Number(r.headers.get("X-Step")),
    count: Number(r.headers.get("X-Count")),
    bodies: (r.headers.get("X-Bodies") ?? "").split(","),
    data: new Float64Array(buf),
  };
}
