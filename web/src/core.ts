/** Carrega (uma vez) o núcleo C++ compilado para WebAssembly. */
import createUniverseCore, { type UniverseCore } from "./wasm/universe_core.js";

let core: Promise<UniverseCore> | null = null;

export function loadCore(): Promise<UniverseCore> {
  core ??= createUniverseCore();
  return core;
}
