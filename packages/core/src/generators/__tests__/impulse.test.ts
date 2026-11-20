import { describe, expect, test } from "bun:test";
import { createImpulseGenerator } from "../impulse.ts";
import { makeCtx } from "../test-ctx.ts";

describe("createImpulseGenerator", () => {
  test("fractional steps keep impulse duration and decay in simulated seconds", () => {
    const generator = createImpulseGenerator({
      type: "impulse",
      baseline: 2,
      amplitude: 8,
      interval: 10,
      duration_s: 1,
      decay: 0.25,
    });
    expect(generator.generate(makeCtx({ simulationTime: 0, dt: 0 }))).toBe(10);
    expect(generator.generate(makeCtx({ simulationTime: 0.5, dt: 0.5 }))).toBe(6);
    expect(generator.generate(makeCtx({ simulationTime: 1, dt: 0.5 }))).toBe(2);
    expect(generator.generate(makeCtx({ simulationTime: 1.5, dt: 0.5 }))).toBe(2);
    expect(generator.generate(makeCtx({ simulationTime: 10, dt: 0.5 }))).toBe(10);
  });

  test("throws when neither rate_per_hour nor interval is set", () => {
    expect(() =>
      createImpulseGenerator({
        type: "impulse",
        baseline: 0,
        amplitude: 1,
        duration_s: 3,
      }),
    ).toThrow();
  });

  test("throws when both rate_per_hour and interval are set", () => {
    expect(() =>
      createImpulseGenerator({
        type: "impulse",
        baseline: 0,
        amplitude: 10,
        duration_s: 3,
        rate_per_hour: 1.8e3,
        interval: 10,
      }),
    ).toThrow();
  });

  test("returns baseline when rate_per_hour=0 (never triggers)", () => {
    const gen = createImpulseGenerator({
      type: "impulse",
      baseline: 5,
      amplitude: 100,
      duration_s: 3,
      rate_per_hour: 0,
    });
    for (let i = 0; i < 10; i++) {
      expect(gen.generate(makeCtx({ tick: i + 1, simulationTime: i + 1 }))).toBe(5);
    }
  });

  test("active for exactly duration non-baseline ticks then returns baseline (no decay)", () => {
    const gen = createImpulseGenerator({
      type: "impulse",
      baseline: 0,
      amplitude: 10,
      duration_s: 3,
      rate_per_hour: 1e9,
    });
    expect(gen.generate(makeCtx({ tick: 1, simulationTime: 1 }))).toBe(10);
    expect(gen.generate(makeCtx({ tick: 2, simulationTime: 2 }))).toBe(10);
    expect(gen.generate(makeCtx({ tick: 3, simulationTime: 3 }))).toBe(10);
    expect(gen.generate(makeCtx({ tick: 4, simulationTime: 4 }))).toBe(0);
    expect(gen.generate(makeCtx({ tick: 5, simulationTime: 5 }))).toBe(10);
  });

  test("applies exponential decay within active window", () => {
    const gen = createImpulseGenerator({
      type: "impulse",
      baseline: 0,
      amplitude: 8,
      duration_s: 4,
      decay: 0.5,
      rate_per_hour: 1e9,
    });
    expect(gen.generate(makeCtx({ tick: 1, simulationTime: 1 }))).toBe(8);
    expect(gen.generate(makeCtx({ tick: 2, simulationTime: 2 }))).toBeCloseTo(4);
    expect(gen.generate(makeCtx({ tick: 3, simulationTime: 3 }))).toBeCloseTo(2);
    expect(gen.generate(makeCtx({ tick: 4, simulationTime: 4 }))).toBeCloseTo(1);
    expect(gen.generate(makeCtx({ tick: 5, simulationTime: 5 }))).toBe(0);
  });

  test("non-zero baseline is included in every output", () => {
    const gen = createImpulseGenerator({
      type: "impulse",
      baseline: 20,
      amplitude: 5,
      duration_s: 2,
      rate_per_hour: 1e9,
    });
    expect(gen.generate(makeCtx({ tick: 1, simulationTime: 1 }))).toBe(25);
    expect(gen.generate(makeCtx({ tick: 2, simulationTime: 2 }))).toBe(25);
    expect(gen.generate(makeCtx({ tick: 3, simulationTime: 3 }))).toBe(20);
  });

  test("interval trigger fires immediately, stays quiet, then fires at the next interval", () => {
    const interval = 10;
    const gen = createImpulseGenerator({
      type: "impulse",
      baseline: 0,
      amplitude: 5,
      duration_s: 1,
      interval,
    });
    expect(gen.generate(makeCtx({ tick: 1, simulationTime: 1 }))).toBe(5);
    for (let t = 2; t <= interval; t++) {
      expect(gen.generate(makeCtx({ tick: t, simulationTime: t }))).toBe(0);
    }
    const nextTrigger = interval + 1;
    expect(gen.generate(makeCtx({ tick: nextTrigger, simulationTime: nextTrigger }))).toBe(5);
  });
});
