/** Cliente da API Python (servida via proxy do Vite em /api). */
import type { Vec3 } from "./physics/vec3";

export interface BodyInfo {
  id: string;
  name: string;
  kind: "star" | "planet" | "dwarf" | "moon";
  naif: number;
  parent: string | null;
  radius_km: number;
  equatorial_radius_km: number;
  polar_radius_km: number;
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

/** Céu compacto: vetores unitários eclípticos, magnitude V e índice de cor B−V. */
export interface StarField {
  count: number;
  dir: Float32Array; // [x, y, z] × count (eclíptico J2000)
  mag: Float32Array;
  bv: Float32Array;
  names: Map<number, string>;
}

export interface EphemerisChunk {
  start: number; // unix s
  step: number; // s
  count: number;
  bodies: string[];
  data: Float64Array; // [corpo][amostra][6]
}

export interface AsteroidMeta {
  source: string;
  count: number;
  epoch_unix: number;
  classes: { code: string; label: string; neo: boolean }[];
  class_counts: Record<string, number>;
  named: { index: number; name: string; H: number; diameter_km: number | null; class: string }[];
}

export interface AsteroidData {
  meta: AsteroidMeta;
  elements: Float32Array; // [a_km, e, i, Ω, ω, M0] x count
  classes: Uint8Array;
}

export interface BodyTextures {
  map: string;
  map_4k?: string; // reserva para GPUs com textura máxima < 8192
  night?: string;
  night_4k?: string;
  clouds?: string;
  clouds_in_night_alpha?: boolean; // nuvens no alfa do mapa noturno
  relief?: { file: string; scale: number; credit?: string }; // declividade (leste, norte) × scale
  ocean_in_alpha?: boolean;
  mean_linear?: number; // refletância média do mapa (linear), para calibrar o albedo
  credit: string;
}

export interface TextureManifest {
  bodies: Record<string, BodyTextures>;
  rings: { saturn?: { file: string; inner_km: number; outer_km: number } };
  sky: { file: string; frame: string; encoding?: string };
  credits: string[];
  sizes?: Record<string, number>; // bytes de cada arquivo: serve de versão para o cache do navegador
}

export interface AstroEvent {
  type: "solar_eclipse" | "lunar_eclipse" | "transit" | "opposition" | "conjunction" | "ring_plane";
  subtype: string;
  time_unix: number;
  title: string;
  subtitle: string;
  focus: string;
  target?: string;
  details: Record<string, number>;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

export const fetchCatalog = () => getJson<Catalog>("/api/catalog");

export async function fetchStarField(): Promise<StarField> {
  const r = await fetch("/api/stars/field");
  if (!r.ok) throw new Error(`estrelas: HTTP ${r.status}`);
  const raw = new Int16Array(await r.arrayBuffer());
  const count = raw.length / 5;
  const dir = new Float32Array(count * 3);
  const mag = new Float32Array(count);
  const bv = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const x = raw[i * 5] / 32767, y = raw[i * 5 + 1] / 32767, z = raw[i * 5 + 2] / 32767;
    const n = Math.hypot(x, y, z) || 1;
    dir[i * 3] = x / n;
    dir[i * 3 + 1] = y / n;
    dir[i * 3 + 2] = z / n;
    mag[i] = raw[i * 5 + 3] / 1000;
    bv[i] = raw[i * 5 + 4] / 1000;
  }
  const names = new Map<number, string>();
  for (const [k, v] of Object.entries(JSON.parse(r.headers.get("X-Names") ?? "{}") as Record<string, string>)) {
    names.set(Number(k), v);
  }
  return { count, dir, mag, bv, names };
}

export async function fetchAsteroids(): Promise<AsteroidData> {
  const meta = await getJson<AsteroidMeta>("/api/asteroids/meta");
  const r = await fetch("/api/asteroids/elements");
  if (!r.ok) throw new Error(`asteroides: HTTP ${r.status}`);
  const buf = await r.arrayBuffer();
  const n = meta.count;
  return {
    meta,
    elements: new Float32Array(buf, 0, n * 6),
    classes: new Uint8Array(buf, n * 6 * 4, n),
  };
}

/** Manifesto dos mapas reais; null se o servidor ainda não os preparou (cai no procedural). */
export async function fetchTextureManifest(): Promise<TextureManifest | null> {
  const r = await fetch("/api/textures/manifest");
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`texturas: HTTP ${r.status}`);
  return r.json() as Promise<TextureManifest>;
}

export const textureUrl = (file: string, version?: number | string) =>
  `/api/textures/${encodeURIComponent(file)}${version ? `?v=${version}` : ""}`;

export async function fetchEvents(start: number, end: number): Promise<AstroEvent[]> {
  const q = new URLSearchParams({ start: start.toFixed(0), end: end.toFixed(0) });
  return (await getJson<{ events: AstroEvent[] }>(`/api/events?${q}`)).events;
}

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
