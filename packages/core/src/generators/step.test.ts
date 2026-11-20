import { describe, expect, test } from "bun:test";
import type { GeneratorContext } from "@miravo/shared";
import { createSeededRNG } from "../rng.ts";
import { createStepGenerator } from "./step.ts";

function makeCtx(simulationTime: number): GeneratorContext {
  return {
    tick: 1,
    simulationTime,
    parameters: {},
    memberValues: new Map(),
    previousProcessValues: new Map(),
    inputPorts: new Map(),
    lifecycleStage: "normal",
    activeFaults: new Set(),
    rng: createSeededRNG(42),
    dt: 1,
  };
}

describe("createStepGenerator", () => {
  test("advances to the next value after each interval", () => {
    const gen = createStepGenerator({ type: "step", values: [10, 20, 30], interval: 5 });
    expect(gen.generate(makeCtx(0))).toBe(10);
    expect(gen.generate(makeCtx(5))).toBe(20);
    expect(gen.generate(makeCtx(10))).toBe(30);
  });

  test("wraps around to the first value after exhausting all values", () => {
    const gen = createStepGenerator({ type: "step", values: [1, 2, 3], interval: 10 });
    expect(gen.generate(makeCtx(30))).toBe(1);
    expect(gen.generate(makeCtx(40))).toBe(2);
  });

  test("fractional simulationTime: steps exactly at interval boundary", () => {
    const gen = createStepGenerator({ type: "step", values: [100, 200], interval: 3 });
    expect(gen.generate(makeCtx(2.9))).toBe(100);
    expect(gen.generate(makeCtx(3.0))).toBe(200);
  });
});
