import { describe, expect, test } from "bun:test";
import { createRampGenerator } from "../ramp.ts";
import { makeCtx } from "../test-ctx.ts";

describe("Ramp Generator", () => {
  test("returns start_value before start_time", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 10,
      rate: 100,
      duration: 5,
      start_time: 2,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(10);
    expect(gen.generate(makeCtx({ simulationTime: 1 }))).toBe(10);
    expect(gen.generate(makeCtx({ simulationTime: 1.99 }))).toBe(10);
  });

  test("ramps linearly during duration", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 0,
      rate: 100,
      duration: 15,
      start_time: 0,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(0);
    expect(gen.generate(makeCtx({ simulationTime: 5 }))).toBe(500);
    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(1000);
    expect(gen.generate(makeCtx({ simulationTime: 15 }))).toBe(1500);
  });

  test("holds final value after duration", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 0,
      rate: 100,
      duration: 10,
      start_time: 0,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(1000);
    expect(gen.generate(makeCtx({ simulationTime: 20 }))).toBe(1000);
    expect(gen.generate(makeCtx({ simulationTime: 100 }))).toBe(1000);
  });

  test("negative rate produces descending ramp", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 1000,
      rate: -100,
      duration: 10,
      start_time: 0,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 5 }))).toBe(500);
    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(0);
    expect(gen.generate(makeCtx({ simulationTime: 20 }))).toBe(0);
  });

  test("duration 0 holds start_value forever", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 42,
      rate: 100,
      duration: 0,
      start_time: 0,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(42);
    expect(gen.generate(makeCtx({ simulationTime: 100 }))).toBe(42);
  });

  test("clamps to min/max bounds", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 0,
      rate: 100,
      duration: 100,
      start_time: 0,
      min: -50,
      max: 500,
    });

    expect(gen.generate(makeCtx({ simulationTime: 5 }))).toBe(500);
    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(500);
  });

  test("deterministic: same time produces same output", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 0,
      rate: 50,
      duration: 20,
      start_time: 5,
      min: null,
      max: null,
    });

    const v1 = gen.generate(makeCtx({ simulationTime: 10 }));
    const v2 = gen.generate(makeCtx({ simulationTime: 10 }));
    expect(v1).toBe(v2);
    expect(v1).toBe(250);
  });

  test("respects start_time offset", () => {
    const gen = createRampGenerator({
      type: "ramp",
      start_value: 100,
      rate: 10,
      duration: 20,
      start_time: 10,
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 9 }))).toBe(100);
    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(100);
    expect(gen.generate(makeCtx({ simulationTime: 20 }))).toBe(200);
    expect(gen.generate(makeCtx({ simulationTime: 30 }))).toBe(300);
    expect(gen.generate(makeCtx({ simulationTime: 40 }))).toBe(300);
  });
});
