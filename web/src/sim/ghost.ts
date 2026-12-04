/**
 * "Fantasmas": o integrador N-corpos C++ (WebAssembly) rodando ao vivo.
 *
 * Parte do estado exato do JPL num instante t0 e daí em diante só usa a física:
 * gravitação newtoniana entre os 11 corpos + (opcional) correção relativística do Sol.
 * Comparar o fantasma com a posição do JPL mostra o quanto a nossa física acerta.
 */
import { fetchEphemeris, type BodyInfo } from "../api";
import type { Simulation, UniverseCore } from "../wasm/universe_core";

const MAX_STEP = 3600; // s — passo máximo do integrador
const METHOD_YOSHIDA4 = 1;
const RESTART_JUMP = 20 * 365.25 * 86_400; // saltos maiores que isso reiniciam a integração

export class GhostSim {
  private sim: Simulation | null = null;
  private starting = false;
  readonly state: Float64Array;
  t0 = NaN; // início da integração (unix s)
  t = NaN; // instante atual do fantasma
  energy0 = 0;
  energyDrift = 0;
  relativity = true;
  ready = false;

  constructor(private core: UniverseCore, private bodies: BodyInfo[]) {
    this.state = new Float64Array(bodies.length * 6);
  }

  private get sunIndex(): number {
    return this.bodies.findIndex((b) => b.id === "sun");
  }

  /** (Re)inicia a partir do estado exato do JPL em t. */
  async start(t: number): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      const chunk = await fetchEphemeris(t, 1, 1);
      this.stop();
      const sim = new this.core.Simulation(this.bodies.length);
      chunk.bodies.forEach((id, k) => {
        const i = this.bodies.findIndex((b) => b.id === id);
        const s = chunk.data.subarray(k * 6, k * 6 + 6);
        sim.setBody(i, this.bodies[i].gm_km3_s2, s[0], s[1], s[2], s[3], s[4], s[5]);
      });
      sim.start(this.relativity, this.sunIndex);
      this.sim = sim;
      this.t0 = this.t = chunk.start;
      this.energy0 = sim.energy();
      this.energyDrift = 0;
      this.state.set(sim.state());
      this.ready = true;
    } finally {
      this.starting = false;
    }
  }

  stop(): void {
    this.sim?.delete();
    this.sim = null;
    this.ready = false;
  }

  setRelativity(on: boolean): void {
    this.relativity = on;
    // trocar a física no meio misturaria os dois modelos: reinicia do estado do JPL
    if (this.sim) void this.start(this.t);
  }

  /** Avança o fantasma até o instante t do relógio. */
  update(t: number): void {
    if (!this.sim || this.starting) return;
    const dt = t - this.t;
    if (dt === 0) return;
    if (Math.abs(dt) > RESTART_JUMP) {
      void this.start(t);
      return;
    }
    this.sim.advance(dt, MAX_STEP, METHOD_YOSHIDA4);
    this.t = t;
    this.state.set(this.sim.state());
    this.energyDrift = Math.abs((this.sim.energy() - this.energy0) / this.energy0);
  }

  position(index: number): [number, number, number] {
    const s = this.state;
    return [s[index * 6], s[index * 6 + 1], s[index * 6 + 2]];
  }
}
