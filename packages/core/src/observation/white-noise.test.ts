import { describe, expect, test } from "bun:test";
import { makeCtx } from "../generators/test-ctx.ts";
import { createSeededRNG } from "../rng.ts";
import { createWhiteNoiseEffect } from "./white-noise.ts";

describe("createWhiteNoiseEffect", () => {
  test("noise mean converges to input value over 500 samples", () => {
    const scale = 100;
    const effect = createWhiteNoiseEffect({ strength: 0.05 }, scale);
    const rng = createSeededRNG(42);

    let sum = 0;
    const n = 500;
    for (let i = 0; i < n; i++) {
      sum += effect.observe(200, makeCtx({ rng })).value;
    }

    // stddev = 0.05 * 100 = 5, SE of mean = 5/sqrt(500) ≈ 0.22
    // Mean should be within ~1 of 200
    expect(sum / n).toBeGreaterThan(198);
    expect(sum / n).toBeLessThan(202);
  });

  test("noise spread scales with strength × scale", () => {
    const rng = createSeededRNG(42);
    const narrow = createWhiteNoiseEffect({ strength: 0.01 }, 100);
    const wide = createWhiteNoiseEffect({ strength: 0.1 }, 100);

    let narrowSpread = 0;
    let wideSpread = 0;
    for (let i = 0; i < 200; i++) {
      narrowSpread = Math.max(narrowSpread, Math.abs(narrow.observe(0, makeCtx({ rng })).value));
      wideSpread = Math.max(wideSpread, Math.abs(wide.observe(0, makeCtx({ rng })).value));
    }

    expect(wideSpread).toBeGreaterThan(narrowSpread * 2);
  });

  test("quality is always good", () => {
    const effect = createWhiteNoiseEffect({ strength: 0.05 }, 100);
    const rng = createSeededRNG(42);

    for (let i = 0; i < 50; i++) {
      expect(effect.observe(100, makeCtx({ rng })).quality).toBe("good");
    }
  });
});
