/** Relógio da simulação: tempo em segundos unix (UTC), com aceleração e pausa. */

export const RATES: { value: number; label: string }[] = [
  { value: -31_557_600, label: "−1 ano/s" },
  { value: -2_629_800, label: "−1 mês/s" },
  { value: -604_800, label: "−1 semana/s" },
  { value: -86_400, label: "−1 dia/s" },
  { value: -3_600, label: "−1 hora/s" },
  { value: -60, label: "−1 min/s" },
  { value: -1, label: "−tempo real" },
  { value: 1, label: "tempo real" },
  { value: 60, label: "1 min/s" },
  { value: 3_600, label: "1 hora/s" },
  { value: 86_400, label: "1 dia/s" },
  { value: 604_800, label: "1 semana/s" },
  { value: 2_629_800, label: "1 mês/s" },
  { value: 31_557_600, label: "1 ano/s" },
];
const REAL_TIME_INDEX = 7;

export class SimClock {
  t: number; // unix s
  rateIndex = REAL_TIME_INDEX;
  paused = false;

  constructor(public min: number, public max: number) {
    this.t = this.clamp(Date.now() / 1000);
  }

  get rate(): number {
    return RATES[this.rateIndex].value;
  }
  get rateLabel(): string {
    return RATES[this.rateIndex].label;
  }
  /** Velocidade efetiva (0 se pausado), em segundos simulados por segundo real. */
  get effectiveRate(): number {
    return this.paused ? 0 : this.rate;
  }

  tick(realDt: number): void {
    if (this.paused) return;
    const next = this.t + realDt * this.rate;
    this.t = this.clamp(next);
    if (this.t !== next) this.paused = true; // chegou ao limite da efeméride
  }

  faster(): void {
    this.rateIndex = Math.min(RATES.length - 1, this.rateIndex + 1);
  }
  slower(): void {
    this.rateIndex = Math.max(0, this.rateIndex - 1);
  }
  now(): void {
    this.t = this.clamp(Date.now() / 1000);
    this.rateIndex = REAL_TIME_INDEX;
    this.paused = false;
  }
  set(t: number): void {
    this.t = this.clamp(t);
  }

  private clamp(t: number): number {
    return Math.min(this.max, Math.max(this.min, t));
  }
}
