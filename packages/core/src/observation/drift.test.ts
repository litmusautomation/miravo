import { describe, expect, test } from "bun:test";
import { makeCtx } from "../generators/test-ctx.ts";
import { createSeededRNG } from "../rng.ts";
import { createDriftEffect } from "./drift.ts";

describe("createDriftEffect", () => {
  test("drift is autocorrelated: consecutive values are closer than independent draws", () => {
    const effect = createDriftEffect({ tau: 50, sigma: 0.01 }, 100);
    const rng = createSeededRNG(42);

    const values: number[] = [];
    for (let t = 0; t < 200; t++) {
      const result = effect.observe(500, makeCtx({ rng, dt: 1, simulationTime: t }));
      values.push(result.value);
    }

    let sumConsecutiveDiff = 0;
    for (let i = 1; i < values.length; i++) {
      const curr = values[i] ?? 0;
      const prev = values[i - 1] ?? 0;
      sumConsecutiveDiff += Math.abs(curr - prev);
    }
    const avgStep = sumConsecutiveDiff / (values.length - 1);
    const spread = Math.max(...values) - Math.min(...values);

    expect(avgStep).toBeLessThan(spread * 0.3);
  });

  test("drift is mean-reverting: stays bounded over 1000 ticks", () => {
    const scale = 100;
    const sigma = 0.02;
    const effect = createDriftEffect({ tau: 30, sigma }, scale);
    const rng = createSeededRNG(99);

    let maxDrift = 0;
    for (let t = 0; t < 1000; t++) {
      const result = effect.observe(0, makeCtx({ rng, dt: 1, simulationTime: t }));
      maxDrift = Math.max(maxDrift, Math.abs(result.value));
    }

    // Stationary variance ≈ sigma² × scale² = (0.02 × 100)² = 4
    // 4σ bound ≈ 8 — drift should not exceed this with overwhelming probability
    expect(maxDrift).toBeLessThan(sigma * scale * 6);
  });

  test("serialize/restore preserves drift state across boundary", () => {
    const effect1 = createDriftEffect({ tau: 50, sigma: 0.01 }, 100);
    const rng1 = createSeededRNG(42);

    for (let t = 0; t < 50; t++) {
      effect1.observe(500, makeCtx({ rng: rng1, dt: 1, simulationTime: t }));
    }

    const state = effect1.serialize();
    expect(typeof state["driftValue"]).toBe("number");

    const effect2 = createDriftEffect({ tau: 50, sigma: 0.01 }, 100);
    const rng2 = createSeededRNG(77);
    effect2.restore(state);

    const rng3 = createSeededRNG(77);
    const r1 = effect1.observe(500, makeCtx({ rng: rng2, dt: 1, simulationTime: 50 }));
    const r2 = effect2.observe(500, makeCtx({ rng: rng3, dt: 1, simulationTime: 50 }));

    expect(r1.value).toBe(r2.value);
  });

  test("restore ignores non-finite driftValue", () => {
    const effect = createDriftEffect({ tau: 50, sigma: 0.01 }, 100);
    const rng = createSeededRNG(42);

    effect.restore({ driftValue: Number.NaN });

    const result = effect.observe(100, makeCtx({ rng, dt: 1 }));
    expect(Math.abs(result.value - 100)).toBeLessThan(5);
  });
});
