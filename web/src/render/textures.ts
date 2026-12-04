/**
 * Texturas procedurais provisórias (geradas em canvas, sem download).
 *
 * Usam ruído 3D amostrado sobre a esfera, então não há costura no meridiano.
 * Projeção equiretangular com longitude 0 no centro (u = 0.5), o mesmo padrão
 * dos mapas planetários reais que entram numa fase seguinte.
 */
import * as THREE from "three";

const W = 512;
const H = 256;

function hash(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// Ruído de gradiente (Perlin): sem os "quadrados" do ruído de valor.
const GRADS: [number, number, number][] = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0], [1, 0, 1], [-1, 0, 1],
  [1, 0, -1], [-1, 0, -1], [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

function noise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = fade(xf), v = fade(yf), w = fade(zf);
  let r = 0;
  for (let dz = 0; dz < 2; dz++)
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        const g = GRADS[Math.floor(hash(xi + dx, yi + dy, zi + dz, seed) * 12) % 12];
        const d = g[0] * (xf - dx) + g[1] * (yf - dy) + g[2] * (zf - dz);
        r += (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w) * d;
      }
  return Math.max(0, Math.min(1, 0.5 + r * 0.75));
}

function fbm(x: number, y: number, z: number, seed: number, octaves = 5): number {
  let amp = 0.5, freq = 1, sum = 0, norm = 0;
  for (let o = 0; o < octaves; o++) {
    // deslocamento por oitava evita que as grades se alinhem
    sum += amp * noise3(x * freq + o * 5.3, y * freq - o * 3.1, z * freq + o * 7.7, seed + o * 17);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

type RGB = [number, number, number];
const hex = (c: string): RGB => {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** Desenha pixel a pixel; f recebe (lat, lon, x, y, z) da esfera unitária. */
function paint(f: (lat: number, lon: number, x: number, y: number, z: number) => RGB): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  for (let j = 0; j < H; j++) {
    const lat = Math.PI / 2 - (j + 0.5) / H * Math.PI;
    const cl = Math.cos(lat), sl = Math.sin(lat);
    for (let i = 0; i < W; i++) {
      const lon = (i + 0.5) / W * 2 * Math.PI - Math.PI;
      const c = f(lat, lon, cl * Math.cos(lon), sl, cl * Math.sin(lon));
      const k = (j * W + i) * 4;
      img.data[k] = c[0];
      img.data[k + 1] = c[1];
      img.data[k + 2] = c[2];
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function gasGiant(seed: number, colors: string[], turbulence: number, bandFreq: number, spot?: { lat: number; lon: number; w: number; h: number; color: string }) {
  const pal = colors.map(hex);
  return paint((lat, lon, x, y, z) => {
    const warp = (fbm(x * 3, y * 3, z * 3, seed) - 0.5) * turbulence * 2;
    const b = Math.sin((y + warp) * bandFreq) * 0.5 + 0.5;
    const b2 = fbm(0, (y + warp * 0.5) * 18, 0, seed + 5, 3);
    const t = clamp01(b * 0.7 + b2 * 0.5 - 0.1) * (pal.length - 1);
    const k = Math.min(pal.length - 2, Math.floor(t));
    let c = mix(pal[k], pal[k + 1], t - k);
    if (spot) {
      const dl = (lat - spot.lat) / spot.h, dn = (lon - spot.lon) / spot.w;
      const d = dl * dl + dn * dn;
      c = mix(c, hex(spot.color), smooth(1, 0.3, d) * 0.85);
    }
    return c;
  });
}

function rocky(seed: number, dark: string, light: string, craters: number, polar?: string) {
  const a = hex(dark), b = hex(light);
  const pts: { x: number; y: number; z: number; r: number }[] = [];
  for (let k = 0; k < craters; k++) {
    const u = hash(k, 1, 2, seed) * 2 - 1, th = hash(k, 3, 4, seed) * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    pts.push({ x: s * Math.cos(th), y: u, z: s * Math.sin(th), r: 0.01 + Math.pow(hash(k, 5, 6, seed), 6) * 0.12 });
  }
  return paint((lat, _lon, x, y, z) => {
    let n = fbm(x * 4, y * 4, z * 4, seed);
    n += (fbm(x * 16, y * 16, z * 16, seed + 9, 3) - 0.5) * 0.35;
    for (const p of pts) {
      const d = Math.hypot(x - p.x, y - p.y, z - p.z) / p.r;
      if (d < 1.2) n += d < 1 ? -0.12 * (1 - d * d) : 0.12 * (1.2 - d) * 5;
    }
    let c = mix(a, b, clamp01((n - 0.5) * 1.8 + 0.5));
    if (polar) c = mix(c, hex(polar), smooth(1.22, 1.35, Math.abs(lat) + fbm(x * 6, y * 6, z * 6, seed + 3) * 0.15));
    return c;
  });
}

function earth() {
  const deep = hex("#0b2a5b"), shallow = hex("#1f5fa0"), green = hex("#3f6b2e"), dry = hex("#a08a5a"), ice = hex("#eef3f7");
  return paint((lat, _lon, x, y, z) => {
    const h = fbm(x * 2.2, y * 2.2, z * 2.2, 42, 6);
    const absLat = Math.abs(lat);
    let c: RGB;
    if (h < 0.55) c = mix(deep, shallow, smooth(0.42, 0.55, h));
    else {
      const arid = smooth(0.15, 0.45, 1 - Math.abs(absLat - 0.4) * 3) * fbm(x * 5, y * 5, z * 5, 7);
      c = mix(green, dry, clamp01(arid * 1.6));
    }
    if (absLat > 1.22 + (fbm(x * 8, y * 8, z * 8, 11) - 0.5) * 0.2) c = ice;
    const cloud = smooth(0.53, 0.68, fbm(x * 4 + 3, y * 9, z * 4, 99, 5));
    return mix(c, [255, 255, 255], cloud * 0.75);
  });
}

function sun() {
  return paint((_lat, _lon, x, y, z) => {
    const g = fbm(x * 40, y * 40, z * 40, 3, 3);
    const s = fbm(x * 6, y * 6, z * 6, 8, 4);
    return mix(hex("#ff9a2e"), hex("#fff3c4"), clamp01(g * 0.9 + s * 0.4 - 0.05));
  });
}

const builders: Record<string, () => THREE.CanvasTexture> = {
  sun,
  mercury: () => rocky(1, "#4f4b47", "#b5afa6", 220),
  venus: () => gasGiant(2, ["#c9a467", "#e8d3a2", "#f3e6c4", "#d9b77d"], 1.6, 5),
  earth,
  moon: () => rocky(4, "#55524e", "#c8c4bc", 260),
  mars: () => rocky(5, "#6e2c19", "#d27a4a", 90, "#f4efe8"),
  jupiter: () => gasGiant(6, ["#8a5a3c", "#c79a6b", "#efe3cc", "#d6b58c", "#a67650"], 0.25, 22,
    { lat: -0.39, lon: 0.6, w: 0.2, h: 0.07, color: "#b5533a" }),
  saturn: () => gasGiant(7, ["#b89a62", "#dcc38d", "#efe0b6", "#cdb27c"], 0.15, 26),
  uranus: () => gasGiant(8, ["#8fc9d1", "#a9dde3", "#bfe8ec"], 0.1, 10),
  neptune: () => gasGiant(9, ["#2c4bb5", "#3f66d6", "#6b8ff0"], 0.35, 14,
    { lat: -0.35, lon: -0.8, w: 0.15, h: 0.06, color: "#1b2c7a" }),
  pluto: () => rocky(10, "#6b5040", "#e2d3be", 40),
};

export function makeBodyTexture(id: string): THREE.Texture | null {
  return builders[id]?.() ?? null;
}

/** Anéis de Saturno: perfil radial de opacidade (C, B, divisão de Cassini, A, Encke). */
export function makeSaturnRingTexture(innerKm: number, outerKm: number): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 1;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(1024, 1);
  for (let i = 0; i < 1024; i++) {
    const r = innerKm + (i / 1023) * (outerKm - innerKm);
    let a = 0;
    if (r < 92_000) a = 0.12; // anel C
    else if (r < 117_580) a = 0.85; // anel B
    else if (r < 122_170) a = 0.05; // divisão de Cassini
    else if (r < 136_775) a = 0.6; // anel A
    if (r > 133_400 && r < 133_740) a = 0; // divisão de Encke
    const grain = 0.85 + 0.15 * Math.sin(r * 0.004) * Math.sin(r * 0.0011);
    const tone = r < 92_000 ? 0.75 : 1;
    img.data[i * 4] = 222 * tone;
    img.data[i * 4 + 1] = 204 * tone;
    img.data[i * 4 + 2] = 160 * tone;
    img.data[i * 4 + 3] = Math.round(255 * a * grain);
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Anel fino para marcar a posição prevista pelo integrador ("fantasma"). */
export function makeRingTexture(): THREE.CanvasTexture {
  const s = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 7;
  ctx.setLineDash([16, 10]);
  ctx.beginPath();
  ctx.arc(s / 2, s / 2, s / 2 - 6, 0, Math.PI * 2);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function makeGlowTexture(): THREE.CanvasTexture {
  const s = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(255,250,230,1)");
  g.addColorStop(0.08, "rgba(255,230,170,0.9)");
  g.addColorStop(0.25, "rgba(255,180,80,0.25)");
  g.addColorStop(1, "rgba(255,140,40,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
