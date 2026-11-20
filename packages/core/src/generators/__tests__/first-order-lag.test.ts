import { describe, expect, test } from "bun:test";
import { createFirstOrderLagGenerator } from "../first-order-lag.ts";
import { makeCtx } from "../test-ctx.ts";

describe("First-Order Lag Generator", () => {
  test("returns initial_value on first tick (dt=0)", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 10,
      initial_value: 25,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "target" },
    });

    const ctx = makeCtx({
      simulationTime: 0,
      memberValues: new Map([["target", 100]]),
    });

    expect(gen.generate(ctx)).toBe(25);
  });

  test("converges toward input over time", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 10,
      initial_value: 0,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "target" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["target", 100]]) }));

    const val1 = gen.generate(
      makeCtx({ simulationTime: 10, memberValues: new Map([["target", 100]]) }),
    );
    expect(val1).toBeCloseTo(63.2, 0);

    const val2 = gen.generate(
      makeCtx({ simulationTime: 30, memberValues: new Map([["target", 100]]) }),
    );
    expect(val2).toBeCloseTo(95, 0);
  });

  test("gain and bias transform the input", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 1,
      initial_value: 0,
      gain: 2,
      bias: 10,
      min: null,
      max: null,
      input: { member: "x" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["x", 50]]) }));

    let val = 0;
    for (let t = 1; t <= 20; t++) {
      val = gen.generate(
        makeCtx({ simulationTime: t, memberValues: new Map([["x", 50]]) }),
      ) as number;
    }
    expect(val).toBeCloseTo(110, 0);
  });

  test("gain and bias can be resolved from parameters", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 1,
      initial_value: 0,
      gain: "$param.scale",
      bias: "$param.offset",
      min: null,
      max: null,
      input: { member: "x" },
    });

    gen.generate(
      makeCtx({
        simulationTime: 0,
        parameters: { scale: 2, offset: 10 },
        memberValues: new Map([["x", 50]]),
      }),
    );

    let val = 0;
    for (let t = 1; t <= 20; t++) {
      val = gen.generate(
        makeCtx({
          simulationTime: t,
          parameters: { scale: 2, offset: 10 },
          memberValues: new Map([["x", 50]]),
        }),
      ) as number;
    }
    expect(val).toBeCloseTo(110, 0);
  });

  test("clamps to min/max bounds", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 1,
      initial_value: 0,
      gain: 1,
      bias: 0,
      min: 0,
      max: 50,
      input: { member: "x" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["x", 100]]) }));

    let val = 0;
    for (let t = 1; t <= 20; t++) {
      val = gen.generate(
        makeCtx({ simulationTime: t, memberValues: new Map([["x", 100]]) }),
      ) as number;
    }

    expect(val).toBe(50);
  });

  test("reads from parameter reference", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 1,
      initial_value: 0,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { param: "setpoint" },
    });

    gen.generate(makeCtx({ simulationTime: 0, parameters: { setpoint: 100 } }));

    let val = 0;
    for (let t = 1; t <= 20; t++) {
      val = gen.generate(makeCtx({ simulationTime: t, parameters: { setpoint: 100 } })) as number;
    }
    expect(val).toBeCloseTo(100, 0);
  });

  test("stable with very large dt relative to tau", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 0.001,
      initial_value: 0,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "x" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["x", 100]]) }));

    const val = gen.generate(
      makeCtx({ simulationTime: 1000, memberValues: new Map([["x", 100]]) }),
    );
    expect(val).toBeCloseTo(100, 0);
    expect(val).toBeLessThanOrEqual(100.001);
  });
});

describe("First-Order Lag Generator: $param initial_value", () => {
  test("starts at the parameter expression and holds it against an equal target", () => {
    const gen = createFirstOrderLagGenerator({
      type: "first-order-lag",
      tau: 90,
      initial_value: "$param.setpoint - 4",
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "target" },
    });
    const parameters = { setpoint: 80 };
    const memberValues = new Map([["target", 76]]);

    expect(gen.generate(makeCtx({ simulationTime: 0, dt: 0, parameters, memberValues }))).toBe(76);
    for (let t = 1; t <= 50; t++) {
      expect(gen.generate(makeCtx({ simulationTime: t, dt: 1, parameters, memberValues }))).toBe(
        76,
      );
    }
  });
});
