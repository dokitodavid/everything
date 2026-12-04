// Tipos do módulo gerado pelo Emscripten (core/wasm/bindings.cpp).
// Os arrays devolvidos são "views" sobre a memória do WASM: copie antes de chamar
// outra função do módulo, pois a memória pode crescer e invalidar a view.

export interface AsteroidField {
  count(): number;
  /** [a(km), e, i, Ω, ω, M0(rad)] x n — preencha diretamente. */
  elements(): Float32Array;
  /** Pré-calcula as órbitas; chame depois de preencher elements(). */
  prepare(mu: number): void;
  /** Posições heliocêntricas (km, eclíptico J2000) após dt segundos da época. */
  propagate(dt: number): Float32Array;
  delete(): void;
}

export interface Simulation {
  setBody(i: number, gm: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): void;
  start(relativity: boolean, central: number): void;
  setRelativity(on: boolean, central: number): void;
  /** method: 0 = leapfrog, 1 = yoshida4, 2 = rk4 */
  advance(duration: number, maxDt: number, method: number): void;
  time(): number;
  energy(): number;
  /** [x, y, z, vx, vy, vz] x n (km, km/s) */
  state(): Float64Array;
  delete(): void;
}

export interface UniverseCore {
  AsteroidField: new (n: number) => AsteroidField;
  Simulation: new (n: number) => Simulation;
  solveKepler(M: number, e: number): number;
}

export default function createUniverseCore(options?: object): Promise<UniverseCore>;
