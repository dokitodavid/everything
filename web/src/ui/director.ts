/**
 * Diretor: roda uma sequência de "deixas" (tomada de câmera, legenda, salto no tempo,
 * velocidade do relógio, quanto segurar). O tour, os eventos e a abertura usam o mesmo motor.
 */
import type { CameraRig, Shot } from "../camera/rig";
import type { SimClock } from "../sim/clock";
import type { Caption, Cinema } from "./cinema";

export interface Cue {
  shot?: Shot;
  caption?: Caption | (() => Caption);
  time?: number; // pula o relógio para este instante (unix s) e espera as efemérides
  rate?: number; // velocidade do relógio (s/s)
  hold?: number; // segundos (reais) depois de chegar
  until?: number; // ou: segura até o relógio passar deste instante
}

export interface DirectorDeps {
  rig: CameraRig;
  clock: SimClock;
  cinema: Cinema;
  hasData: (t: number) => boolean;
  prefetch: (shot: Shot) => void;
}

export class Director {
  name = "";
  private cues: Cue[] = [];
  private i = -1;
  private phase: "idle" | "data" | "fly" | "hold" = "idle";
  private holdEnd = 0;
  private onEnd: (() => void) | null = null;

  constructor(private readonly d: DirectorDeps) {}

  get playing(): boolean {
    return this.phase !== "idle";
  }

  /** Índice da deixa atual e total, para a interface. */
  get step(): [number, number] {
    return [this.i + 1, this.cues.length];
  }

  play(name: string, cues: Cue[], onEnd?: () => void): void {
    this.stop(false);
    this.name = name;
    this.cues = cues;
    this.i = -1;
    this.onEnd = onEnd ?? null;
    this.next(performance.now());
  }

  stop(notify = true): void {
    if (this.phase === "idle") return;
    this.phase = "idle";
    this.d.cinema.caption(null);
    this.d.clock.paused = false;
    const cb = this.onEnd;
    this.onEnd = null;
    this.name = "";
    if (notify) cb?.();
  }

  /** Pula para a próxima deixa (seta para a direita). */
  skip(): void {
    if (this.phase === "idle") return;
    if (this.phase === "fly") this.d.rig.finish();
    this.next(performance.now());
  }

  update(now: number): void {
    if (this.phase === "idle") return;
    const c = this.cues[this.i];
    if (this.phase === "data") {
      if (this.d.hasData(this.d.clock.t)) this.startShot(c, now);
    } else if (this.phase === "fly") {
      if (!this.d.rig.flying) this.arrive(c, now);
    } else if (this.phase === "hold") {
      let done: boolean;
      if (c.until !== undefined) {
        done = this.d.clock.rate >= 0 ? this.d.clock.t >= c.until : this.d.clock.t <= c.until;
      } else {
        done = now >= this.holdEnd;
        if (now > this.holdEnd - 900) this.d.cinema.caption(null);
      }
      if (done) this.next(now);
    }
  }

  private next(now: number): void {
    this.i++;
    if (this.i >= this.cues.length) {
      this.stop();
      return;
    }
    const c = this.cues[this.i];
    if (c.time !== undefined) {
      this.d.clock.set(c.time);
      this.d.clock.paused = true; // parado até as efemérides do novo instante chegarem
      this.phase = "data";
    } else {
      this.startShot(c, now);
    }
  }

  private startShot(c: Cue, now: number): void {
    if (c.rate !== undefined) this.d.clock.setRate(c.rate, false);
    this.d.clock.paused = false;
    if (c.shot) {
      this.d.prefetch(c.shot);
      this.d.rig.flyTo(c.shot, now);
      this.phase = "fly";
    } else {
      this.arrive(c, now);
    }
  }

  private arrive(c: Cue, now: number): void {
    this.phase = "hold";
    this.holdEnd = now + (c.hold ?? 6) * 1000;
    if (c.caption) this.d.cinema.caption(typeof c.caption === "function" ? c.caption() : c.caption);
  }
}
