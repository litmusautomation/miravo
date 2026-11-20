import { describe, expect, test } from "bun:test";
import { createSeededRNG } from "../../rng.ts";
import { createMeanRevertingNoiseGenerator } from "../mean-reverting-noise.ts";
import { makeCtx } from "../test-ctx.ts";

describe("Mean-Reverting Noise Generator", () => {
  test("determinism: same seed and config produces identical sequences", () => {
    const config = {
      type: "mean-reverting-noise" as const,
      mean: 100,
      tau: 60,
      sigma: 2,
      min: null,
      max: null,
    };

    const gen1 = createMeanRevertingNoiseGenerator(config);
    const gen2 = createMeanRevertingNoiseGenerator(config);

    const seq1: number[] = [];
    const seq2: number[] = [];
    for (let t = 0; t <= 10; t++) {
      seq1.push(gen1.generate(makeCtx({ simulationTime: t, rng: createSeededRNG(42) })) as number);
      seq2.push(gen2.generate(makeCtx({ simulationTime: t, rng: createSeededRNG(42) })) as number);
    }

    expect(seq1).toEqual(seq2);
  });

  test("initial_value defaults to mean when not specified", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 50,
      tau: 60,
      sigma: 2,
      min: null,
      max: null,
    });

    const val = gen.generate(makeCtx({ simulationTime: 0 }));
    expect(val).toBe(50);
  });

  test("mean can be resolved from parameters", () => {
    const gen = createMeanRevertingNoiseGenerator(
      {
        type: "mean-reverting-noise",
        mean: "$param.target_mean",
        tau: 60,
        sigma: 2,
        min: null,
        max: null,
      },
      "test-model",
    );

    const val = gen.generate(makeCtx({ simulationTime: 0, parameters: { target_mean: 75 } }));
    expect(val).toBe(75);
  });

  test("uses initial_value when specified", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 50,
      tau: 60,
      sigma: 2,
      initial_value: 75,
      min: null,
      max: null,
    });

    const val = gen.generate(makeCtx({ simulationTime: 0 }));
    expect(val).toBe(75);
  });

  test("reverts toward mean over time", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 100,
      tau: 10,
      sigma: 0.01,
      initial_value: 200,
      min: null,
      max: null,
    });

    let val = 200;
    const rng = createSeededRNG(42);
    for (let t = 1; t <= 100; t++) {
      val = gen.generate(makeCtx({ simulationTime: t, rng })) as number;
    }

    expect(val).toBeCloseTo(100, 0);
  });

  test("variance stays bounded (does not grow like random walk)", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 0,
      tau: 10,
      sigma: 1,
      min: null,
      max: null,
    });

    const rng = createSeededRNG(42);
    const values: number[] = [];
    for (let t = 1; t <= 500; t++) {
      values.push(gen.generate(makeCtx({ simulationTime: t, rng })) as number);
    }

    const later = values.slice(250);
    const mean = later.reduce((a, b) => a + b, 0) / later.length;
    const variance = later.reduce((a, b) => a + (b - mean) ** 2, 0) / later.length;

    expect(variance).toBeLessThan(5);
    expect(variance).toBeGreaterThan(0.1);
  });

  test("clamps to min/max bounds", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 50,
      tau: 10,
      sigma: 100,
      min: 0,
      max: 100,
    });

    const rng = createSeededRNG(42);
    for (let t = 1; t <= 100; t++) {
      const val = gen.generate(makeCtx({ simulationTime: t, rng }));
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(100);
    }
  });

  test("produces distinct values across ticks", () => {
    const gen = createMeanRevertingNoiseGenerator({
      type: "mean-reverting-noise",
      mean: 100,
      tau: 60,
      sigma: 5,
      min: null,
      max: null,
    });

    const rng = createSeededRNG(42);
    const values = new Set<number>();
    for (let t = 1; t <= 20; t++) {
      values.add(gen.generate(makeCtx({ simulationTime: t, rng })) as number);
    }

    expect(values.size).toBeGreaterThan(10);
  });
});
