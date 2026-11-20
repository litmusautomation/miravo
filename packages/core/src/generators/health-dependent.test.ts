import { describe, expect, test } from "bun:test";
import type { GeneratorContext } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createSeededRNG } from "../rng.ts";
import { createHealthDependentGenerator } from "./health-dependent.ts";

function makeCtx(
  lifecycleStage: string,
  overrides: Partial<GeneratorContext> = {},
): GeneratorContext {
  return {
    tick: 1,
    simulationTime: 1,
    parameters: {},
    memberValues: new Map(),
    previousProcessValues: new Map(),
    inputPorts: new Map(),
    lifecycleStage,
    activeFaults: new Set(),
    rng: createSeededRNG(42),
    dt: 1,
    ...overrides,
  };
}

describe("createHealthDependentGenerator", () => {
  test("throws GeneratorConfigError when stages object is empty", () => {
    expect(() =>
      createHealthDependentGenerator({ type: "health-dependent", stages: {} }, "pump", "rpm"),
    ).toThrow(GeneratorConfigError);
  });

  test("delegates to the sub-generator for the matching lifecycle stage", () => {
    const gen = createHealthDependentGenerator(
      {
        type: "health-dependent",
        stages: {
          healthy: { type: "noise", center: 100, stddev: 0 },
          degraded: { type: "noise", center: 200, stddev: 0 },
        },
      },
      "pump",
      "vibration",
    );
    expect(gen.generate(makeCtx("healthy"))).toBe(100);
    expect(gen.generate(makeCtx("degraded"))).toBe(200);
  });

  test("falls back to the first configured stage for an unmapped lifecycle stage", () => {
    const gen = createHealthDependentGenerator(
      {
        type: "health-dependent",
        stages: {
          healthy: { type: "noise", center: 50, stddev: 0 },
        },
      },
      "pump",
      "rpm",
    );
    expect(gen.generate(makeCtx("critical"))).toBe(50);
    expect(gen.generate(makeCtx("unknown-stage"))).toBe(50);
  });

  test("preserves string output from state-machine sub-generator", () => {
    const gen = createHealthDependentGenerator(
      {
        type: "health-dependent",
        stages: {
          normal: {
            type: "state-machine",
            states: ["running", "idle"],
            initial: "running",
            transitions: [{ from: "running", to: "idle", rate_per_hour: 0 }],
          },
        },
      },
      "pump",
      "status",
    );
    expect(gen.generate(makeCtx("normal"))).toBe("running");
  });
});
