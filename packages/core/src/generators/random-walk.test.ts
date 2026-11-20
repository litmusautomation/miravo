import { describe, expect, test } from "bun:test";
import { GeneratorConfigError } from "@miravo/shared";
import { createSeededRNG } from "../rng.ts";
import { createRandomWalkGenerator } from "./random-walk.ts";
import { makeCtx } from "./test-ctx.ts";

describe("createRandomWalkGenerator", () => {
  test("random-walk increments scale by sqrt(dt) and zero-time evaluations do not walk", () => {
    const config = { type: "random-walk" as const, min: -1000, max: 1000, step: 1 };
    const full = createRandomWalkGenerator(config, "pump", "rpm");
    const quarter = createRandomWalkGenerator(config, "pump", "rpm");
    const paused = createRandomWalkGenerator(config, "pump", "rpm");
    const fullRng = createSeededRNG(42);
    const quarterRng = createSeededRNG(42);
    for (let i = 0; i < 100; i++) {
      const oneSecond = full.generate(makeCtx({ rng: fullRng, dt: 1 }));
      const quarterSecond = quarter.generate(makeCtx({ rng: quarterRng, dt: 0.25 }));
      if (typeof oneSecond !== "number") throw new Error("Expected numeric random-walk output.");
      expect(quarterSecond).toBeCloseTo(oneSecond / 2, 12);
      expect(paused.generate(makeCtx({ dt: 0 }))).toBe(0);
    }
  });

  test("throws GeneratorConfigError when min is not below max", () => {
    for (const [min, max] of [
      [10, 10],
      [50, 10],
    ] as const) {
      expect(() =>
        createRandomWalkGenerator({ type: "random-walk", min, max, step: 1 }, "pump", "rpm"),
      ).toThrow(GeneratorConfigError);
    }
  });

  test("output always stays within [min, max] over 500 ticks", () => {
    const gen = createRandomWalkGenerator(
      { type: "random-walk", min: 0, max: 100, step: 5 },
      "pump",
      "rpm",
    );
    const rng = createSeededRNG(42);
    for (let i = 0; i < 500; i++) {
      const value = gen.generate(makeCtx({ rng })) as number;
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
  });

  test("closure state: value evolves across calls (not always the same)", () => {
    const gen = createRandomWalkGenerator(
      { type: "random-walk", min: 0, max: 1000, step: 50 },
      "pump",
      "rpm",
    );
    const rng = createSeededRNG(1);
    const seen = new Set<number>();
    for (let i = 0; i < 30; i++) {
      seen.add(gen.generate(makeCtx({ rng })) as number);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  test("two assets maintain independent closure state", () => {
    const gen1 = createRandomWalkGenerator(
      { type: "random-walk", min: 0, max: 100, step: 5 },
      "pump",
      "rpm",
    );
    const gen2 = createRandomWalkGenerator(
      { type: "random-walk", min: 0, max: 100, step: 5 },
      "pump",
      "rpm",
    );
    const v1 = gen1.generate(makeCtx({ rng: createSeededRNG(42) }));
    const v2 = gen2.generate(makeCtx({ rng: createSeededRNG(42) }));
    expect(v1).toBe(v2);

    gen1.generate(makeCtx({ rng: createSeededRNG(1) }));
    const gen2second = gen2.generate(makeCtx({ rng: createSeededRNG(1) }));
    const gen1third = gen1.generate(makeCtx({ rng: createSeededRNG(1) }));
    expect(gen1third).not.toBe(gen2second);
  });
});
