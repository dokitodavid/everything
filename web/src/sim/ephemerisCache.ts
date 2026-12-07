/**
 * Cache de janelas de efeméride.
 *
 * O servidor entrega estados (r, v) numa grade de tempos; aqui guardamos algumas
 * janelas e interpolamos (Hermite) para qualquer instante. O tamanho da janela e
 * o passo se adaptam à velocidade do tempo: em "1 ano/s" pedimos décadas com passo
 * de dias; em tempo real, alguns dias com passo de 30 minutos.
 */
import { fetchEphemeris, type EphemerisChunk } from "../api";
import { hermiteState } from "../physics/hermite";

const MAX_WINDOWS = 4;
const MAX_SAMPLES = 1201;
const MIN_SPAN = 4 * 86_400;
const MIN_STEP = 1_800;
const LOOKAHEAD_REAL_SECONDS = 40;

interface Window extends EphemerisChunk {
  end: number;
  bodyIndex: Map<string, number>;
}

export class EphemerisCache {
  private windows: Window[] = [];
  private pending: Promise<void> | null = null;
  private retryAt = 0; // depois de um erro, espera um pouco (senão seria um pedido por quadro)
  private failures = 0;
  lastError: string | null = null;

  constructor(private coverage: { start_unix: number; end_unix: number }) {}

  get loading(): boolean {
    return this.pending !== null;
  }

  private plan(rate: number): { span: number; step: number } {
    const span = Math.max(MIN_SPAN, Math.abs(rate) * LOOKAHEAD_REAL_SECONDS);
    const step = Math.max(MIN_STEP, span / (MAX_SAMPLES - 1));
    return { span, step };
  }

  /** Melhor janela (mais fina) que cobre t. */
  private find(t: number): Window | undefined {
    let best: Window | undefined;
    for (const w of this.windows) {
      if (t >= w.start && t <= w.end && (!best || w.step < best.step)) best = w;
    }
    return best;
  }

  /** Há dados para o instante t? */
  has(t: number): boolean {
    return this.find(t) !== undefined;
  }

  /** Chamado a cada quadro: garante dados para o instante atual e pré-carrega à frente. */
  update(t: number, rate: number): void {
    if (this.pending || performance.now() < this.retryAt) return;
    const { span, step } = this.plan(rate);
    const w = this.find(t);
    const dir = rate >= 0 ? 1 : -1;

    if (!w || w.step > step * 2.5) {
      // sem dados adequados: janela nova ao redor de t, inclinada na direção do movimento
      const start = dir > 0 ? t - span * 0.15 : t - span * 0.85;
      this.request(start, span, step);
      return;
    }
    // pré-carregamento: falta menos de metade da janela na direção do movimento
    const remaining = dir > 0 ? w.end - t : t - w.start;
    if (rate !== 0 && remaining < (w.end - w.start) * 0.5) {
      const start = dir > 0 ? w.end - step : w.start - span + step;
      if (!this.find(dir > 0 ? w.end + step : w.start - step)) this.request(start, span, step);
    }
  }

  private request(start: number, span: number, step: number): void {
    const lo = this.coverage.start_unix;
    const hi = this.coverage.end_unix;
    start = Math.max(lo, Math.min(start, hi - step));
    // alinha a grade para reaproveitar o cache HTTP
    start = Math.max(lo, Math.floor(start / step) * step);
    let count = Math.min(MAX_SAMPLES, Math.floor(span / step) + 1);
    count = Math.max(2, Math.min(count, Math.floor((hi - start) / step) + 1));

    this.pending = fetchEphemeris(start, step, count)
      .then((chunk) => {
        const bodyIndex = new Map(chunk.bodies.map((id, i) => [id, i]));
        this.windows.push({ ...chunk, end: chunk.start + chunk.step * (chunk.count - 1), bodyIndex });
        if (this.windows.length > MAX_WINDOWS) this.windows.shift();
        this.lastError = null;
        this.failures = 0;
      })
      .catch((err: unknown) => {
        this.lastError = String(err);
        console.error(err);
        // 1 s, 2 s, 4 s… até 15 s: o servidor pode estar reiniciando
        this.retryAt = performance.now() + Math.min(15_000, 1000 * 2 ** this.failures++);
      })
      .finally(() => {
        this.pending = null;
      });
  }

  /** Estado interpolado [x,y,z,vx,vy,vz] (km, km/s). Retorna false se não há dados. */
  state(bodyId: string, t: number, out: Float64Array): boolean {
    const w = this.find(t);
    if (!w) return false;
    const b = w.bodyIndex.get(bodyId);
    if (b === undefined) return false;
    const f = (t - w.start) / w.step;
    const i = Math.min(w.count - 2, Math.max(0, Math.floor(f)));
    const base = b * w.count * 6;
    hermiteState(w.data, base + i * 6, w.data, base + (i + 1) * 6, w.step, f - i, out);
    return true;
  }
}
