import { describe, expect, test } from "bun:test";
import type { IntegratorGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createIntegratorGenerator } from "../integrator.ts";
import { makeCtx } from "../test-ctx.ts";

function createTestConfig(overrides: Partial<IntegratorGenerator> = {}): IntegratorGenerator {
  return {
    type: "integrator",
    initial_value: 0,
    gain: 1,
    bias_rate: 0,
    min: -Infinity,
    max: Infinity,
    wrap: false,
    wrap_at: null,
    input: { member: "flow" },
    ...overrides,
  };
}

describe("Integrator Generator", () => {
  test("returns initial_value on first tick (dt=0)", () => {
    const gen = createIntegratorGenerator(createTestConfig({ initial_value: 50 }));

    expect(
      gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 10]]) })),
    ).toBe(50);
  });

  test("accumulates input rate over time", () => {
    const gen = createIntegratorGenerator(createTestConfig());

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 10]]) }));

    expect(
      gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["flow", 10]]) })),
    ).toBe(10);

    expect(
      gen.generate(makeCtx({ simulationTime: 2, memberValues: new Map([["flow", 10]]) })),
    ).toBe(20);
  });

  test("gain applies unit conversion", () => {
    const gen = createIntegratorGenerator(createTestConfig({ gain: 0.5 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 20]]) }));

    expect(
      gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["flow", 20]]) })),
    ).toBe(10);
  });

  test("bias_rate adds constant accumulation", () => {
    const gen = createIntegratorGenerator(createTestConfig({ bias_rate: 5 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 0]]) }));

    expect(gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["flow", 0]]) }))).toBe(
      5,
    );
  });

  test("clamps to min/max (tank behavior)", () => {
    const gen = createIntegratorGenerator(
      createTestConfig({ initial_value: 95, min: 0, max: 100 }),
    );

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 10]]) }));

    expect(
      gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["flow", 10]]) })),
    ).toBe(100);

    expect(
      gen.generate(makeCtx({ simulationTime: 2, memberValues: new Map([["flow", 10]]) })),
    ).toBe(100);
  });

  test("wrap mode: odometer wraps at wrap_at", () => {
    const gen = createIntegratorGenerator(
      createTestConfig({
        initial_value: 9990,
        wrap: true,
        wrap_at: 10000,
        input: { member: "count" },
      }),
    );

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["count", 20]]) }));

    expect(
      gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["count", 20]]) })),
    ).toBe(10);
  });

  test("zero input keeps value constant (no drift)", () => {
    const gen = createIntegratorGenerator(createTestConfig({ initial_value: 42 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["flow", 0]]) }));

    for (let t = 1; t <= 10; t++) {
      expect(
        gen.generate(makeCtx({ simulationTime: t, memberValues: new Map([["flow", 0]]) })),
      ).toBe(42);
    }
  });

  test("throws for invalid wrap_at when wrap mode is enabled", () => {
    expect(() =>
      createIntegratorGenerator(
        createTestConfig({ wrap: true, wrap_at: 0 }),
        "tank-model",
        "runtime_hours",
      ),
    ).toThrow(GeneratorConfigError);
  });
});

describe("Integrator Generator: $param initial_value", () => {
  test("accumulates from the parameter value", () => {
    const gen = createIntegratorGenerator({
      type: "integrator",
      initial_value: "$param.start",
      gain: 1,
      bias_rate: 0,
      min: -Infinity,
      max: Infinity,
      wrap: false,
      wrap_at: null,
      input: { member: "rate" },
    });
    const parameters = { start: 40 };
    const memberValues = new Map([["rate", 2]]);

    expect(gen.generate(makeCtx({ simulationTime: 0, dt: 0, parameters, memberValues }))).toBe(40);
    expect(gen.generate(makeCtx({ simulationTime: 1, dt: 1, parameters, memberValues }))).toBe(42);
    expect(gen.generate(makeCtx({ simulationTime: 2, dt: 1, parameters, memberValues }))).toBe(44);
  });
});
