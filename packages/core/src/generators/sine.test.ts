import { describe, expect, test } from "bun:test";
import { createSineGenerator } from "./sine.ts";
import { makeCtx } from "./test-ctx.ts";

describe("createSineGenerator", () => {
  test("value at simulationTime=0 equals center (sin(0)=0)", () => {
    const gen = createSineGenerator(
      { type: "sine", center: 1500, amplitude: 50, period: 60 },
      "pump",
    );
    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(1500);
  });

  test("peak = center + amplitude at t = period/4", () => {
    const gen = createSineGenerator(
      { type: "sine", center: 100, amplitude: 20, period: 100 },
      "pump",
    );
    expect(gen.generate(makeCtx({ simulationTime: 25 }))).toBeCloseTo(120, 5);
  });

  test("trough = center - amplitude at t = 3×period/4", () => {
    const gen = createSineGenerator(
      { type: "sine", center: 100, amplitude: 20, period: 100 },
      "pump",
    );
    expect(gen.generate(makeCtx({ simulationTime: 75 }))).toBeCloseTo(80, 5);
  });

  test("output stays within [center - amplitude, center + amplitude]", () => {
    const gen = createSineGenerator(
      { type: "sine", center: 1000, amplitude: 200, period: 100 },
      "pump",
    );
    for (let t = 0; t < 1000; t++) {
      const value = gen.generate(makeCtx({ simulationTime: t })) as number;
      expect(value).toBeGreaterThanOrEqual(800);
      expect(value).toBeLessThanOrEqual(1200);
    }
  });

  test("resolves $param.X center from asset parameters", () => {
    const gen = createSineGenerator(
      { type: "sine", center: "$param.rated_rpm", amplitude: 0, period: 100 },
      "pump",
    );
    expect(gen.generate(makeCtx({ simulationTime: 0, parameters: { rated_rpm: 1800 } }))).toBe(
      1800,
    );
  });
});
