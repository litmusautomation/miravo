import { describe, expect, test } from "bun:test";
import { createSeededRNG } from "../rng.ts";
import { createNoiseGenerator } from "./noise.ts";
import { makeCtx } from "./test-ctx.ts";

describe("createNoiseGenerator", () => {
  test("stddev=0 returns exactly center", () => {
    const gen = createNoiseGenerator({ type: "noise", center: 500, stddev: 0 }, "pump");
    expect(gen.generate(makeCtx())).toBe(500);
  });

  test("with stddev>0: output is not always exactly center", () => {
    const gen = createNoiseGenerator({ type: "noise", center: 100, stddev: 10 }, "pump");
    const rng = createSeededRNG(42);
    const values = new Set<number>();
    for (let i = 0; i < 20; i++) {
      values.add(gen.generate(makeCtx({ rng })) as number);
    }
    expect(values.size).toBeGreaterThan(1);
  });

  test("sample mean over 500 draws converges to center", () => {
    // 3σ/√500 ≈ 1.3 — the mean should be within 2 of center with high probability
    const gen = createNoiseGenerator({ type: "noise", center: 200, stddev: 10 }, "pump");
    const rng = createSeededRNG(99);
    let sum = 0;
    const n = 500;
    for (let i = 0; i < n; i++) {
      sum += gen.generate(makeCtx({ rng })) as number;
    }
    expect(sum / n).toBeGreaterThan(198);
    expect(sum / n).toBeLessThan(202);
  });

  test("resolves $param.X center from asset parameters", () => {
    const gen = createNoiseGenerator(
      { type: "noise", center: "$param.setpoint", stddev: 0 },
      "pump",
    );
    expect(gen.generate(makeCtx({ parameters: { setpoint: 250 } }))).toBe(250);
  });
});
