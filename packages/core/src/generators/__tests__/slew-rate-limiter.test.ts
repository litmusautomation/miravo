import { describe, expect, test } from "bun:test";
import { createSlewRateLimiterGenerator } from "../slew-rate-limiter.ts";
import { makeCtx } from "../test-ctx.ts";

describe("Slew Rate Limiter Generator", () => {
  test("returns initial_value on first tick", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 100,
      initial_value: 50,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    expect(
      gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 1000]]) })),
    ).toBe(50);
  });

  test("limits rising rate", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 100,
      initial_value: 0,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 1000]]) }));

    const val = gen.generate(
      makeCtx({ simulationTime: 1, memberValues: new Map([["cmd", 1000]]) }),
    );
    expect(val).toBe(100);
  });

  test("limits falling rate", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 100,
      rate_down: 50,
      initial_value: 1000,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 0]]) }));

    const val = gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["cmd", 0]]) }));
    expect(val).toBe(950);
  });

  test("symmetric rate when rate_down not specified", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 200,
      initial_value: 500,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 0]]) }));

    const val = gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["cmd", 0]]) }));
    expect(val).toBe(300);
  });

  test("follows input exactly when within rate limit", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 1000,
      initial_value: 0,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 50]]) }));

    const val = gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["cmd", 50]]) }));
    expect(val).toBe(50);
  });

  test("clamps to min/max", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 1000,
      initial_value: 0,
      min: 0,
      max: 100,
      input: { member: "cmd" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["cmd", 500]]) }));

    const val = gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["cmd", 500]]) }));
    expect(val).toBe(100);
  });

  test("realistic VFD ramp: reaches target after enough time", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 200,
      rate_down: 300,
      initial_value: 0,
      min: null,
      max: null,
      input: { member: "cmd" },
    });

    let val = 0;
    for (let t = 0; t <= 8; t++) {
      val = gen.generate(
        makeCtx({ simulationTime: t, memberValues: new Map([["cmd", 1500]]) }),
      ) as number;
    }

    expect(val).toBe(1500);
  });
});

describe("Slew Rate Limiter Generator: $param initial_value", () => {
  test("starts at the parameter value and limits the first move from it", () => {
    const gen = createSlewRateLimiterGenerator({
      type: "slew-rate-limiter",
      rate_up: 5,
      initial_value: "$param.start",
      min: null,
      max: null,
      input: { member: "target" },
    });
    const parameters = { start: 55 };
    const memberValues = new Map([["target", 100]]);

    expect(gen.generate(makeCtx({ simulationTime: 0, dt: 0, parameters, memberValues }))).toBe(55);
    expect(gen.generate(makeCtx({ simulationTime: 1, dt: 1, parameters, memberValues }))).toBe(60);
  });
});
