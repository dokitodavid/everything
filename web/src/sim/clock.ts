/**
 * Relógio da simulação: tempo em segundos unix (UTC), com aceleração e pausa.
 *
 * Mudanças de velocidade são suaves: a velocidade anda em escala asinh (logarítmica dos dois
 * lados do zero), então ir de "1 ano/s" para "tempo real" desacelera como uma câmera de cinema,
 * em vez de dar um tranco.
 */

export const RATES: number[] = [
  -31_557_600, -2_629_800, -604_800, -86_400, -21_600, -3_600, -600, -60, -1,
  1, 60, 600, 3_600, 21_600, 86_400, 604_800, 2_629_800, 31_557_600,
];
const REAL_TIME_INDEX = RATES.indexOf(1);
const SMOOTH_S = 0.3;

const nf = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });

export function rateLabel(v: number): string {
  if (v === 0) return "parado";
  const s = v < 0 ? "−" : "";
  const a = Math.abs(v);
  if (a === 1) return `${s}tempo real`;
  const units: [number, string][] = [[31_557_600, "ano"], [2_629_800, "mês"], [604_800, "semana"], [86_400, "dia"], [3_600, "h"], [60, "min"]];
  for (const [u, name] of units) {
    if (a >= u) {
      const n = a / u;
      const plural = n >= 2 ? ({ ano: "anos", mês: "meses", semana: "semanas", dia: "dias" } as Record<string, string>)[name] ?? name : name;
      return `${s}${nf.format(n)} ${plural}/s`;
    }
  }
  return `${s}${nf.format(a)}×`;
}

export class SimClock {
  t: number; // unix s
  paused = false;
  private target = 1; // velocidade pedida (s simulados por s real)
  private y = Math.asinh(1); // velocidade atual, em asinh

  constructor(public min: number, public max: number) {
    this.t = this.clamp(Date.now() / 1000);
  }

  /** Velocidade pedida. */
  get rate(): number {
    return this.target;
  }
  /** Velocidade de fato agora (suavizada). */
  get currentRate(): number {
    return Math.sinh(this.y);
  }
  /** Velocidade efetiva (0 se pausado). */
  get effectiveRate(): number {
    return this.paused ? 0 : this.currentRate;
  }
  get rateLabel(): string {
    return rateLabel(this.target);
  }
  get changing(): boolean {
    return Math.abs(Math.asinh(this.target) - this.y) > 1e-3;
  }

  tick(realDt: number): void {
    if (this.paused) return;
    const goal = Math.asinh(this.target);
    this.y += (goal - this.y) * (1 - Math.exp(-realDt / SMOOTH_S));
    if (Math.abs(goal - this.y) < 1e-3) this.y = goal;
    const next = this.t + realDt * Math.sinh(this.y);
    this.t = this.clamp(next);
    if (this.t !== next) this.paused = true; // chegou ao limite da efeméride
  }

  setRate(value: number, smooth = true): void {
    this.target = value;
    if (!smooth) this.y = Math.asinh(value);
  }

  faster(): void {
    const i = RATES.findIndex((r) => r > this.target + 1e-9);
    this.setRate(RATES[i < 0 ? RATES.length - 1 : i]);
  }
  slower(): void {
    let i = -1;
    for (let k = RATES.length - 1; k >= 0; k--) if (RATES[k] < this.target - 1e-9) { i = k; break; }
    this.setRate(RATES[i < 0 ? 0 : i]);
  }
  now(): void {
    this.t = this.clamp(Date.now() / 1000);
    this.setRate(RATES[REAL_TIME_INDEX], false);
    this.paused = false;
  }
  set(t: number): void {
    this.t = this.clamp(t);
  }

  private clamp(t: number): number {
    return Math.min(this.max, Math.max(this.min, t));
  }
}
