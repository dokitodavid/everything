/**
 * Exposição automática, como o olho (ou uma câmera de cinema) se adaptando à luz.
 *
 * A cena é renderizada em unidades físicas: uma superfície branca a 1 UA do Sol vale 1 e o
 * disco solar vale ~46 mil. A exposição mede o "assunto" do quadro (o corpo em foco, ou o Sol se
 * ele domina a tela) e se adapta em escala logarítmica com uma constante de tempo de meio
 * segundo: chegar a Netuno escurece de leve, encarar o Sol fecha o diafragma.
 */
export const AU_KM = 149_597_870.7;

/** Fração do disco de raio angular r encoberta por um disco de raio R a uma separação d (rad). */
export function diskOverlap(r: number, R: number, d: number): number {
  if (d >= r + R) return 0;
  if (d <= Math.abs(R - r)) return R >= r ? 1 : (R * R) / (r * r);
  const r2 = r * r, R2 = R * R;
  const a1 = Math.acos(Math.min(1, Math.max(-1, (d * d + r2 - R2) / (2 * d * r))));
  const a2 = Math.acos(Math.min(1, Math.max(-1, (d * d + R2 - r2) / (2 * d * R))));
  const k = Math.sqrt(Math.max(0, (-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  return (r2 * a1 + R2 * a2 - 0.5 * k) / (Math.PI * r2);
}

/** Ângulo entre dois vetores, estável para ângulos pequenos (atan2 de |a×b| e a·b). */
export function angleBetween(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  return Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz);
}

export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export class AutoExposure {
  private logValue = Math.log(2);
  private logTarget = Math.log(2);

  get value(): number {
    return Math.exp(this.logValue);
  }

  /** true enquanto ainda está se adaptando (para o laço saber que precisa redesenhar). */
  get adapting(): boolean {
    return Math.abs(this.logTarget - this.logValue) > 0.01;
  }

  update(target: number, dt: number, tau = 0.5): number {
    this.logTarget = Math.log(Math.max(1e-9, target));
    this.logValue += (this.logTarget - this.logValue) * (1 - Math.exp(-Math.max(0, dt) / tau));
    return this.value;
  }

  snap(target: number): void {
    this.logValue = this.logTarget = Math.log(Math.max(1e-9, target));
  }
}
