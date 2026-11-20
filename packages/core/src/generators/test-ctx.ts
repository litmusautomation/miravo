import type { GeneratorContext } from "@miravo/shared";
import { createSeededRNG } from "../rng.ts";

export function makeCtx(overrides: Partial<GeneratorContext> = {}): GeneratorContext {
  return {
    tick: 1,
    simulationTime: 1,
    parameters: {},
    memberValues: new Map(),
    previousProcessValues: new Map(),
    inputPorts: new Map(),
    lifecycleStage: "healthy",
    activeFaults: new Set(),
    rng: createSeededRNG(42),
    dt: 1,
    ...overrides,
  };
}
