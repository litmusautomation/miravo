import { describe, expect, test } from "bun:test";
import { createChirpGenerator } from "../chirp.ts";
import { makeCtx } from "../test-ctx.ts";

describe("Chirp Generator", () => {
  const baseConfig = {
    type: "chirp" as const,
    center: 0,
    amplitude: 1,
    start_freq_hz: 1,
    end_freq_hz: 10,
    sweep_duration: 10,
    sweep: "linear" as const,
  };

  test("non-repeating chirp frequency is clamped at end_freq_hz after sweep ends", () => {
    const gen = createChirpGenerator({ ...baseConfig, repeat: false }, "model");

    gen.generate(makeCtx({ simulationTime: 10, dt: 0.05 }));
    const v11 = gen.generate(makeCtx({ simulationTime: 11, dt: 0.05 }));
    const v12 = gen.generate(makeCtx({ simulationTime: 12, dt: 0.05 }));
    const v21 = gen.generate(makeCtx({ simulationTime: 21, dt: 0.05 }));
    const v22 = gen.generate(makeCtx({ simulationTime: 22, dt: 0.05 }));

    const d1 = Math.abs(Number(v12) - Number(v11));
    const d2 = Math.abs(Number(v22) - Number(v21));
    expect(d1).toBeCloseTo(d2, 2);
  });

  test("repeating chirp is continuous at sweep boundary", () => {
    const gen = createChirpGenerator({ ...baseConfig, repeat: true }, "model");

    gen.generate(makeCtx({ simulationTime: 0, dt: 0.1 }));
    const atBoundary = gen.generate(makeCtx({ simulationTime: 10, dt: 0.1 }));
    const justAfter = gen.generate(makeCtx({ simulationTime: 10.1, dt: 0.1 }));

    expect(Math.abs(Number(atBoundary) - Number(justAfter))).toBeLessThan(0.1);
  });

  test("exponential sweep is not stuck at zero in second half", () => {
    const gen = createChirpGenerator(
      {
        ...baseConfig,
        start_freq_hz: 1,
        end_freq_hz: 100,
        sweep: "exponential" as const,
        repeat: false,
      },
      "model",
    );

    let simTime = 0;
    const dt = 0.01;
    for (let i = 0; i < 700; i++) {
      gen.generate(makeCtx({ simulationTime: simTime, dt }));
      simTime += dt;
    }
    const later = gen.generate(makeCtx({ simulationTime: simTime, dt }));
    expect(Math.abs(Number(later))).not.toBeCloseTo(0, 2);
  });

  test("deterministic: same sequence of simulation times produces same output", () => {
    const gen1 = createChirpGenerator({ ...baseConfig, repeat: false }, "model");
    const gen2 = createChirpGenerator({ ...baseConfig, repeat: false }, "model");

    for (let t = 0; t < 10; t++) {
      gen1.generate(makeCtx({ simulationTime: t * 0.5, dt: 0.5 }));
    }
    const v1 = gen1.generate(makeCtx({ simulationTime: 5.0, dt: 0.5 }));

    for (let t = 0; t < 10; t++) {
      gen2.generate(makeCtx({ simulationTime: t * 0.5, dt: 0.5 }));
    }
    const v2 = gen2.generate(makeCtx({ simulationTime: 5.0, dt: 0.5 }));

    expect(v1).toBe(v2);
  });

  test("respects center offset", () => {
    const gen = createChirpGenerator(
      { ...baseConfig, center: 100, amplitude: 10, repeat: false },
      "model",
    );

    const peak = gen.generate(makeCtx({ simulationTime: 2.5, dt: 0.1 }));
    expect(Number(peak)).toBeGreaterThan(100);
  });

  test("amplitude bounds the tag", () => {
    const gen = createChirpGenerator({ ...baseConfig, repeat: false }, "model");

    for (let t = 0; t < 50; t++) {
      const val = gen.generate(makeCtx({ simulationTime: t * 0.25, dt: 0.25 }));
      expect(Math.abs(Number(val))).toBeLessThanOrEqual(1);
    }
  });
});
