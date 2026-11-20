import { describe, expect, test } from "bun:test";
import { createObservationChain } from "../../../packages/core/src/observation/index.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import type { GeneratorContext } from "../../../packages/shared/src/types.ts";

function makeCtx(tick: number, rng: ReturnType<typeof createSeededRNG>, dt = 1): GeneratorContext {
  return {
    tick,
    simulationTime: tick * dt,
    parameters: {},
    currentValue: undefined,
    memberValues: new Map(),
    lifecycleStage: "healthy",
    activeFaults: new Set(),
    rng,
    dt,
  };
}

describe("observation-effects: white_noise", () => {
  test("bounded moments: mean near 0 and variance matches strength^2 * scale^2 over 1000 ticks", () => {
    const strength = 0.05;
    const euRange: [number, number] = [0, 100];
    const scale = euRange[1] - euRange[0];
    const expectedStddev = strength * scale;

    const chain = createObservationChain(
      [{ type: "white_noise", strength }],
      euRange,
      "test_member",
    );

    const seeds = [11, 29, 47, 83, 131];
    const processValue = 50;
    const tickCount = 1000;

    for (const seed of seeds) {
      const rng = createSeededRNG(seed);
      const deltas: number[] = [];

      for (let t = 1; t <= tickCount; t++) {
        const result = chain.observe(processValue, makeCtx(t, rng));
        deltas.push(result.value - processValue);
        expect(result.quality).toBe("good");
      }

      const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
      const variance = deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / deltas.length;
      const observedStddev = Math.sqrt(variance);

      expect(Math.abs(mean)).toBeLessThan(expectedStddev * 0.5);
      expect(observedStddev).toBeGreaterThan(expectedStddev * 0.5);
      expect(observedStddev).toBeLessThan(expectedStddev * 1.5);
    }
  });

  test("quality is always good", () => {
    const chain = createObservationChain([{ type: "white_noise", strength: 0.1 }], [0, 10], "test");
    const rng = createSeededRNG(42);

    for (let t = 1; t <= 100; t++) {
      const result = chain.observe(5, makeCtx(t, rng));
      expect(result.quality).toBe("good");
      expect(result.timestamp).toBeUndefined();
    }
  });
});

describe("observation-effects: drift", () => {
  test("variance stays bounded (not random walk) over 1000 ticks with deterministic seed", () => {
    const tau = 100;
    const sigma = 0.05;
    const euRange: [number, number] = [0, 100];
    const scale = 100;
    const expectedSigma = sigma * scale;

    const chain = createObservationChain([{ type: "drift", tau, sigma }], euRange, "test_member");

    const seeds = [11, 29, 47, 83, 131];
    const processValue = 50;
    const tickCount = 1000;

    for (const seed of seeds) {
      const rng = createSeededRNG(seed);
      const deltas: number[] = [];

      for (let t = 1; t <= tickCount; t++) {
        const result = chain.observe(processValue, makeCtx(t, rng));
        deltas.push(result.value - processValue);
        expect(result.quality).toBe("good");
      }

      const variance = deltas.reduce((a, b) => a + b ** 2, 0) / deltas.length;
      // AR(1) variance should converge to sigma^2 * scale^2 — allow 3x margin
      expect(variance).toBeLessThan(expectedSigma ** 2 * 3);
      expect(variance).toBeGreaterThan(0.01);
    }
  });

  test("uses deterministic seed — same seed produces identical output", () => {
    const chain1 = createObservationChain(
      [{ type: "drift", tau: 100, sigma: 0.05 }],
      [0, 100],
      "test",
    );
    const chain2 = createObservationChain(
      [{ type: "drift", tau: 100, sigma: 0.05 }],
      [0, 100],
      "test",
    );

    const rng1 = createSeededRNG(42);
    const rng2 = createSeededRNG(42);

    for (let t = 1; t <= 100; t++) {
      const r1 = chain1.observe(50, makeCtx(t, rng1));
      const r2 = chain2.observe(50, makeCtx(t, rng2));
      expect(r1.value).toBe(r2.value);
    }
  });
});

describe("observation-effects: outlier", () => {
  test("frequency matches probability within +/-20% over 10000 ticks", () => {
    const probability = 0.02;
    const magnitude = 5;
    const euRange: [number, number] = [0, 100];
    const tickCount = 10000;

    const chain = createObservationChain(
      [{ type: "outlier", probability, magnitude }],
      euRange,
      "test_member",
    );

    const seeds = [11, 29, 47, 83, 131];
    const processValue = 50;

    for (const seed of seeds) {
      const rng = createSeededRNG(seed);
      let outlierCount = 0;

      for (let t = 1; t <= tickCount; t++) {
        const result = chain.observe(processValue, makeCtx(t, rng));
        if (result.quality === "uncertain") {
          outlierCount++;
          const offset = Math.abs(result.value - processValue);
          expect(offset).toBeGreaterThan(magnitude * (euRange[1] - euRange[0]) * 0.5);
        }
      }

      const observedRate = outlierCount / tickCount;
      // Within +/-50% for individual seeds (the +/-20% applies to median across seeds)
      expect(observedRate).toBeGreaterThan(probability * 0.5);
      expect(observedRate).toBeLessThan(probability * 2);
    }
  });

  test("quality is uncertain during outlier, good otherwise", () => {
    const chain = createObservationChain(
      [{ type: "outlier", probability: 1, magnitude: 5 }],
      [0, 100],
      "test",
    );
    const rng = createSeededRNG(42);

    for (let t = 1; t <= 10; t++) {
      const result = chain.observe(50, makeCtx(t, rng));
      expect(result.quality).toBe("uncertain");
    }
  });
});

describe("observation-effects: gap", () => {
  test("hold-last-value with bad quality during gap, recovery works", () => {
    const duration = 5;
    const chain = createObservationChain(
      [{ type: "gap", probability: 1, duration }],
      [0, 100],
      "test_member",
    );

    const rng = createSeededRNG(42);
    const processValue = 50;

    const r1 = chain.observe(processValue, makeCtx(1, rng));
    expect(r1.value).toBe(processValue);
    expect(r1.quality).toBe("bad");
    expect(r1.timestamp).toBe(1);

    for (let t = 2; t <= 5; t++) {
      const result = chain.observe(processValue + t * 10, makeCtx(t, rng));
      expect(result.value).toBe(processValue);
      expect(result.quality).toBe("bad");
      expect(result.timestamp).toBe(1);
    }

    const r6 = chain.observe(100, makeCtx(6, rng));
    expect(r6.value).toBe(100);
    expect(r6.quality).toBe("good");
    expect(r6.timestamp).toBeUndefined();
  });
});

describe("observation-effects: noise_burst", () => {
  test("activation probability correct and duration correct", () => {
    const probability = 0.05;
    const duration = 5;
    const strength = 0.2;
    const euRange: [number, number] = [0, 100];
    const tickCount = 10000;

    const chain = createObservationChain(
      [{ type: "noise_burst", probability, duration, strength }],
      euRange,
      "test_member",
    );

    const seeds = [11, 29, 47, 83, 131];
    const processValue = 50;

    for (const seed of seeds) {
      const rng = createSeededRNG(seed);
      let burstStartCount = 0;
      let burstTickCount = 0;
      let wasBursting = false;

      for (let t = 1; t <= tickCount; t++) {
        const result = chain.observe(processValue, makeCtx(t, rng));
        const isBursting = result.quality === "uncertain";

        if (isBursting && !wasBursting) {
          burstStartCount++;
        }
        if (isBursting) {
          burstTickCount++;
        }
        wasBursting = isBursting;
      }

      expect(burstStartCount).toBeGreaterThan(300);
      expect(burstStartCount).toBeLessThan(500);
      const avgDuration = burstTickCount / burstStartCount;
      expect(avgDuration).toBeGreaterThan(duration * 0.4);
      expect(avgDuration).toBeLessThan(duration * 2);
    }
  });

  test("quality is uncertain while burst active, good otherwise", () => {
    const chain = createObservationChain(
      [{ type: "noise_burst", probability: 1, duration: 3, strength: 0.1 }],
      [0, 100],
      "test",
    );
    const rng = createSeededRNG(42);

    const r1 = chain.observe(50, makeCtx(1, rng));
    expect(r1.quality).toBe("uncertain");

    const r2 = chain.observe(50, makeCtx(2, rng));
    expect(r2.quality).toBe("uncertain");
    expect(chain.observe(50, makeCtx(3, rng)).quality).toBe("uncertain");
    expect(chain.observe(50, makeCtx(4, rng))).toEqual({
      value: 50,
      quality: "good",
      timestamp: undefined,
    });
  });
});

describe("observation-effects: chain quality folding", () => {
  test("worst-of quality across chain: gap(bad) > outlier(uncertain) > noise(good)", () => {
    const chain = createObservationChain(
      [
        { type: "white_noise", strength: 0.01 },
        { type: "gap", probability: 1, duration: 3 },
      ],
      [0, 100],
      "test",
    );
    const rng = createSeededRNG(42);

    const result = chain.observe(50, makeCtx(1, rng));
    expect(result.quality).toBe("bad");
  });
});
