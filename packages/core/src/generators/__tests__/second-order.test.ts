import { describe, expect, test } from "bun:test";
import type { SecondOrderGenerator } from "@miravo/shared";
import { createSecondOrderGenerator } from "../second-order.ts";
import { makeCtx } from "../test-ctx.ts";

function createTestConfig(overrides: Partial<SecondOrderGenerator> = {}): SecondOrderGenerator {
  return {
    type: "second-order",
    natural_freq_hz: 0.1,
    damping_ratio: 1,
    initial_value: 0,
    initial_velocity: 0,
    gain: 1,
    bias: 0,
    min: null,
    max: null,
    input: { member: "sp" },
    ...overrides,
  };
}

describe("Second-Order Generator", () => {
  test("returns initial_value on first tick (dt=0)", () => {
    const gen = createSecondOrderGenerator(
      createTestConfig({ natural_freq_hz: 0.05, damping_ratio: 0.3, initial_value: 25 }),
    );

    expect(gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 100]]) }))).toBe(
      25,
    );
  });

  test("underdamped response overshoots before settling", () => {
    const gen = createSecondOrderGenerator(createTestConfig({ damping_ratio: 0.2 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 100]]) }));

    let maxVal = 0;
    let val = 0;
    for (let t = 1; t <= 2000; t++) {
      val = gen.generate(
        makeCtx({
          simulationTime: t * 0.05,
          memberValues: new Map([["sp", 100]]),
        }),
      ) as number;
      if (val > maxVal) maxVal = val;
    }

    expect(maxVal).toBeGreaterThan(100);

    expect(val).toBeCloseTo(100, 0);
  });

  test("overdamped response does not overshoot", () => {
    const gen = createSecondOrderGenerator(createTestConfig({ damping_ratio: 2.0 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 100]]) }));

    for (let t = 1; t <= 1000; t++) {
      const val = gen.generate(
        makeCtx({
          simulationTime: t * 0.1,
          memberValues: new Map([["sp", 100]]),
        }),
      );
      expect(val).toBeLessThanOrEqual(100.01);
    }
  });

  test("gain and bias transform input", () => {
    const gen = createSecondOrderGenerator(
      createTestConfig({ natural_freq_hz: 1, gain: 2, bias: 10 }),
    );

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 50]]) }));

    let val = 0;
    for (let t = 1; t <= 200; t++) {
      val = gen.generate(
        makeCtx({
          simulationTime: t * 0.1,
          memberValues: new Map([["sp", 50]]),
        }),
      ) as number;
    }
    expect(val).toBeCloseTo(110, 0);
  });

  test("gain and bias can be resolved from parameters", () => {
    const gen = createSecondOrderGenerator(
      createTestConfig({ natural_freq_hz: 1, gain: "$param.scale", bias: "$param.offset" }),
    );

    gen.generate(
      makeCtx({
        simulationTime: 0,
        parameters: { scale: 2, offset: 10 },
        memberValues: new Map([["sp", 50]]),
      }),
    );

    let val = 0;
    for (let t = 1; t <= 200; t++) {
      val = gen.generate(
        makeCtx({
          simulationTime: t * 0.1,
          parameters: { scale: 2, offset: 10 },
          memberValues: new Map([["sp", 50]]),
        }),
      ) as number;
    }
    expect(val).toBeCloseTo(110, 0);
  });

  test("clamps to min/max and zeroes velocity", () => {
    const gen = createSecondOrderGenerator(
      createTestConfig({ natural_freq_hz: 0.5, damping_ratio: 0.1, min: 0, max: 120 }),
    );

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 100]]) }));

    for (let t = 1; t <= 500; t++) {
      const val = gen.generate(
        makeCtx({
          simulationTime: t * 0.1,
          memberValues: new Map([["sp", 100]]),
        }),
      );
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(120);
    }
  });

  test("initial velocity creates motion from start", () => {
    const gen = createSecondOrderGenerator(createTestConfig({ initial_velocity: 100 }));

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["sp", 0]]) }));

    const val1 = gen.generate(makeCtx({ simulationTime: 0.1, memberValues: new Map([["sp", 0]]) }));
    expect(val1).toBeGreaterThan(0);
  });
});

describe("Second-Order Generator: $param initial_value", () => {
  test("starts at the parameter value and stays there against an equal target", () => {
    const gen = createSecondOrderGenerator({
      type: "second-order",
      natural_freq_hz: 0.005,
      damping_ratio: 0.7,
      initial_velocity: 0,
      initial_value: "$param.level",
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "target" },
    });
    const parameters = { level: 3.6 };
    const memberValues = new Map([["target", 3.6]]);

    expect(gen.generate(makeCtx({ simulationTime: 0, dt: 0, parameters, memberValues }))).toBe(3.6);
    expect(gen.generate(makeCtx({ simulationTime: 1, dt: 1, parameters, memberValues }))).toBe(3.6);
  });
});
