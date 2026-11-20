import { describe, expect, test } from "bun:test";
import { makeCtx } from "../generators/test-ctx.ts";
import { createDeadbandEffect } from "./deadband.ts";

describe("createDeadbandEffect", () => {
  test("holds until the move strictly exceeds the band, then reports and re-centres", () => {
    const effect = createDeadbandEffect(0.5);
    const out = [10, 10.3, 10.5, 10.6, 10.2, 11.2, 10.9].map(
      (v) => effect.observe(v, makeCtx()).value,
    );

    expect(out).toEqual([10, 10, 10, 10.6, 10.6, 11.2, 11.2]);
  });

  test("reduces reported changes by an order of magnitude over a slow ramp", () => {
    const effect = createDeadbandEffect(1);
    let changes = 0;
    let previous: number | undefined;
    for (let i = 0; i <= 1000; i++) {
      const reported = effect.observe(i * 0.05, makeCtx()).value;
      if (reported !== previous) changes++;
      previous = reported;
    }

    expect(changes).toBe(48);
  });

  test("serialize/restore keeps the held value across a restart", () => {
    const first = createDeadbandEffect(2);
    first.observe(50, makeCtx());
    const state = first.serialize();

    const restored = createDeadbandEffect(2);
    restored.restore(state);

    expect(restored.observe(51.5, makeCtx()).value).toBe(50);
    expect(restored.observe(52.5, makeCtx()).value).toBe(52.5);
  });
});
