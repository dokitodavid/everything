/**
 * Resolução adaptativa: se os quadros passam de ~24 ms, desenha com menos pixels (até metade
 * da densidade da tela); quando sobra folga por alguns segundos, volta a subir. Se baixar a
 * resolução não adiantou (tela de 30 Hz, gargalo nos vértices ou na CPU), desfaz e espera um
 * pouco antes de tentar de novo — a cena muda (outro zoom, outras camadas ligadas).
 */
export class AdaptiveResolution {
  ratio: number;
  readonly max: number;
  readonly min: number;
  private avg = 16.7;
  private lastChange = 0;
  private pending: { ratio: number; avg: number } | null = null;
  private lockedUntil = 0;

  constructor() {
    this.max = Math.min(window.devicePixelRatio || 1, 2);
    // nunca abaixo de ~0,9 numa tela comum: ampliar uma imagem menor é o que deixa tudo "pixelado"
    this.min = Math.max(0.9, this.max * 0.6);
    this.ratio = this.max;
  }

  get frameMs(): number {
    return this.avg;
  }

  /** Recebe a duração do último quadro; devolve true se a resolução mudou. */
  sample(dtMs: number, now: number): boolean {
    if (dtMs > 120 || document.hidden) return false; // engasgos e abas em segundo plano não contam
    this.avg += (dtMs - this.avg) * 0.04;
    const since = now - this.lastChange;
    if (this.pending && since > 2500) {
      const gained = this.avg < this.pending.avg * 0.9;
      const before = this.pending.ratio;
      this.pending = null;
      if (!gained) {
        this.lockedUntil = now + 30_000;
        return this.set(before, now);
      }
    }
    if (since < 1500) return false;
    if (this.avg > 24 && this.ratio > this.min && now > this.lockedUntil) {
      this.pending = { ratio: this.ratio, avg: this.avg };
      return this.set(Math.max(this.min, this.ratio * 0.82), now);
    }
    if (this.avg < 17.5 && this.ratio < this.max && since > 6000) return this.set(Math.min(this.max, this.ratio * 1.12), now);
    return false;
  }

  private set(r: number, now: number): boolean {
    if (Math.abs(r - this.ratio) < 1e-3) return false;
    this.ratio = r;
    this.lastChange = now;
    return true;
  }
}
