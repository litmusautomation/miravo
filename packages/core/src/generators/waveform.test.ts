import { describe, expect, test } from "bun:test";
import type { WaveformGenerator } from "@miravo/shared";
import { makeCtx } from "./test-ctx.ts";
import { createWaveformGenerator } from "./waveform.ts";

function makeConfig(
  shape: WaveformGenerator["shape"],
  overrides?: Partial<WaveformGenerator>,
): WaveformGenerator {
  return {
    type: "waveform",
    shape,
    center: 0,
    amplitude: 10,
    period: 100,
    duty_cycle: 0.5,
    ...overrides,
  };
}

describe("createWaveformGenerator", () => {
  test("sawtooth sweeps from -amplitude to +amplitude over one period", () => {
    const gen = createWaveformGenerator(makeConfig("sawtooth"), "test");

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBeCloseTo(-10);
    expect(gen.generate(makeCtx({ simulationTime: 50 }))).toBeCloseTo(0);
    expect(gen.generate(makeCtx({ simulationTime: 99 }))).toBeCloseTo(10, 0);
    expect(gen.generate(makeCtx({ simulationTime: 100 }))).toBeCloseTo(-10);
  });

  test("triangle peaks at mid-period and returns to -amplitude at boundaries", () => {
    const gen = createWaveformGenerator(makeConfig("triangle"), "test");

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBeCloseTo(-10);
    expect(gen.generate(makeCtx({ simulationTime: 25 }))).toBeCloseTo(0);
    expect(gen.generate(makeCtx({ simulationTime: 50 }))).toBeCloseTo(10);
    expect(gen.generate(makeCtx({ simulationTime: 75 }))).toBeCloseTo(0);
  });

  test("square alternates between +amplitude and -amplitude at duty_cycle boundary", () => {
    const gen = createWaveformGenerator(makeConfig("square", { duty_cycle: 0.3 }), "test");

    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(10);
    expect(gen.generate(makeCtx({ simulationTime: 50 }))).toBe(-10);
  });

  test("pulse outputs amplitude during duty cycle and 0 outside", () => {
    const gen = createWaveformGenerator(makeConfig("pulse", { duty_cycle: 0.4 }), "test");

    expect(gen.generate(makeCtx({ simulationTime: 20 }))).toBe(10);
    expect(gen.generate(makeCtx({ simulationTime: 60 }))).toBe(0);
  });

  test("center offsets all shapes", () => {
    const gen = createWaveformGenerator(makeConfig("square", { center: 100 }), "test");

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(110);
    expect(gen.generate(makeCtx({ simulationTime: 75 }))).toBe(90);
  });

  test("negative simulationTime wraps correctly (no NaN)", () => {
    const gen = createWaveformGenerator(makeConfig("sawtooth"), "test");

    const val = gen.generate(makeCtx({ simulationTime: -25 }));
    expect(Number.isFinite(val)).toBe(true);
    expect(val).toBeCloseTo(5);
  });
});
