import { describe, expect, test } from "bun:test";
import { makeCtx } from "../generators/test-ctx.ts";
import { createSeededRNG } from "../rng.ts";
import { createStuckEffect } from "./stuck.ts";

function run(
  config: Parameters<typeof createStuckEffect>[0],
  seed: number,
  ticks: number,
): { value: number; quality: string }[] {
  const effect = createStuckEffect(config);
  const rng = createSeededRNG(seed);
  const out: { value: number; quality: string }[] = [];
  for (let t = 0; t < ticks; t++) {
    const { value, quality } = effect.observe(100 + t, makeCtx({ rng, dt: 1 }));
    out.push({ value, quality });
  }
  return out;
}

describe("createStuckEffect", () => {
  test("probability 1 freezes the first value for duration_s ticks then recovers", () => {
    const out = run({ probability: 1, duration_s: 5, quality: "good" }, 1, 7);

    expect(out.slice(0, 5).map((o) => o.value)).toEqual([100, 100, 100, 100, 100]);
    expect(out[5]).toEqual({ value: 105, quality: "good" });
    expect(out[6]?.value).toBe(106);
  });

  test("quality is good by default for a silent freeze and uncertain when configured", () => {
    const silent = run({ probability: 1, duration_s: 3, quality: "good" }, 1, 2);
    const flagged = run({ probability: 1, duration_s: 3, quality: "uncertain" }, 1, 2);

    expect(silent.map((o) => o.quality)).toEqual(["good", "good"]);
    expect(flagged.map((o) => o.quality)).toEqual(["uncertain", "uncertain"]);
  });

  test("never freezes at probability 0", () => {
    const out = run({ probability: 0, duration_s: 5, quality: "good" }, 1, 50);

    expect(out.map((o) => o.value)).toEqual(Array.from({ length: 50 }, (_, i) => 100 + i));
  });

  test("range duration is sampled per freeze and deterministic for a seed", () => {
    const config = { probability: 0.05, duration_s: [10, 30] as const, quality: "good" as const };
    const a = run(config, 7, 400);
    const b = run(config, 7, 400);
    const other = run(config, 8, 400);

    expect(a).toEqual(b);
    expect(a).not.toEqual(other);
    let longest = 1;
    let current = 1;
    for (let i = 1; i < a.length; i++) {
      current = a[i]?.value === a[i - 1]?.value ? current + 1 : 1;
      longest = Math.max(longest, current);
    }
    expect(longest).toBeGreaterThanOrEqual(10);
    expect(longest).toBeLessThanOrEqual(30);
  });

  test("serialize/restore resumes an in-flight freeze", () => {
    const effect = createStuckEffect({ probability: 1, duration_s: 10, quality: "good" });
    effect.observe(42, makeCtx());
    const restored = createStuckEffect({ probability: 0, duration_s: 10, quality: "good" });
    restored.restore(effect.serialize());

    expect(restored.observe(99, makeCtx()).value).toBe(42);
  });
});
