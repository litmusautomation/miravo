import { describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { makeCtx } from "../generators/test-ctx.ts";
import { createQuantizeEffect } from "./quantize.ts";

const observe = (effect: ReturnType<typeof createQuantizeEffect>, v: number): number =>
  effect.observe(v, makeCtx()).value;

describe("createQuantizeEffect", () => {
  test("resolution snaps to the grid without float residue", () => {
    const effect = createQuantizeEffect({ resolution: 0.1 }, undefined);

    expect(observe(effect, 0.34)).toBe(0.3);
    expect(observe(effect, 0.36)).toBe(0.4);
    expect(observe(effect, 21.449)).toBe(21.4);
    expect(observe(effect, -0.26)).toBe(-0.3);
  });

  test("bits derives step = span / (2^bits - 1) anchored at eu_range min", () => {
    const effect = createQuantizeEffect({ bits: 8 }, [20, 275]);

    expect(observe(effect, 100.4)).toBe(100);
    expect(observe(effect, 100.6)).toBe(101);
    expect(observe(effect, 20)).toBe(20);
    expect(observe(effect, 275)).toBe(275);
  });

  test("12-bit grid over [0, 4095] has unit steps and yields at most 4096 levels", () => {
    const effect = createQuantizeEffect({ bits: 12 }, [0, 4095]);
    const levels = new Set<number>();
    for (let i = 0; i < 1000; i++) levels.add(observe(effect, i * 4.0951));

    expect([...levels].every((v) => Number.isInteger(v))).toBe(true);
    expect(levels.size).toBe(1000);
  });

  test("is idempotent and stateless", () => {
    const effect = createQuantizeEffect({ bits: 12 }, [0, 150]);
    const once = observe(effect, 73.3333);

    expect(observe(effect, once)).toBe(once);
    expect(observe(effect, 73.3333)).toBe(once);
  });

  test("bits without eu_range throws an actionable error", () => {
    let thrown: unknown;
    try {
      createQuantizeEffect({ bits: 12 }, undefined);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(MiravoError);
    expect((thrown as MiravoError).fix).toContain("eu_range");
  });
});
