import { describe, expect, test } from "bun:test";
import { makeCtx } from "../test-ctx.ts";
import { createTransportDelayGenerator } from "../transport-delay.ts";

describe("Transport Delay Generator", () => {
  test("returns initial_value before delay elapses", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 10,
      initial_value: 20,
      interpolation: "linear",
      input: { member: "upstream" },
    });

    expect(
      gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["upstream", 100]]) })),
    ).toBe(20);
    expect(
      gen.generate(makeCtx({ simulationTime: 5, memberValues: new Map([["upstream", 100]]) })),
    ).toBe(20);
    expect(
      gen.generate(makeCtx({ simulationTime: 9, memberValues: new Map([["upstream", 100]]) })),
    ).toBe(20);
  });

  test("holds the first input value before delay elapses when initial_value is omitted", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 10,
      interpolation: "linear",
      input: { member: "upstream" },
    });

    for (const [t, upstream] of [
      [0, 70],
      [5, 80],
      [9, 90],
    ] as const) {
      expect(
        gen.generate(
          makeCtx({ simulationTime: t, memberValues: new Map([["upstream", upstream]]) }),
        ),
      ).toBe(70);
    }
  });

  test("outputs delayed input value after delay elapses", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 5,
      initial_value: 0,
      interpolation: "linear",
      input: { member: "x" },
    });

    for (let t = 0; t <= 10; t++) {
      gen.generate(makeCtx({ simulationTime: t, memberValues: new Map([["x", 100]]) }));
    }

    const val = gen.generate(makeCtx({ simulationTime: 11, memberValues: new Map([["x", 100]]) }));
    expect(val).toBeCloseTo(100, 5);
  });

  test("delay=0 is pass-through", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 0,
      initial_value: 0,
      interpolation: "linear",
      input: { member: "x" },
    });

    expect(gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["x", 42]]) }))).toBe(
      42,
    );
    expect(gen.generate(makeCtx({ simulationTime: 2, memberValues: new Map([["x", 99]]) }))).toBe(
      99,
    );
  });

  test("step input appears delayed", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 3,
      initial_value: 0,
      interpolation: "zoh",
      input: { member: "x" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["x", 0]]) }));
    gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["x", 0]]) }));
    gen.generate(makeCtx({ simulationTime: 2, memberValues: new Map([["x", 0]]) }));
    gen.generate(makeCtx({ simulationTime: 3, memberValues: new Map([["x", 100]]) }));

    expect(gen.generate(makeCtx({ simulationTime: 4, memberValues: new Map([["x", 100]]) }))).toBe(
      0,
    );

    expect(gen.generate(makeCtx({ simulationTime: 5, memberValues: new Map([["x", 100]]) }))).toBe(
      0,
    );

    expect(gen.generate(makeCtx({ simulationTime: 6, memberValues: new Map([["x", 100]]) }))).toBe(
      100,
    );
  });

  test("linear interpolation between buffer entries", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 5,
      initial_value: 0,
      interpolation: "linear",
      input: { member: "x" },
    });

    for (let t = 0; t <= 10; t++) {
      gen.generate(makeCtx({ simulationTime: t, memberValues: new Map([["x", t * 10]]) }));
    }

    const val = gen.generate(
      makeCtx({ simulationTime: 10.5, memberValues: new Map([["x", 105]]) }),
    );
    expect(val).toBeCloseTo(55, 0);
  });

  test("delay can be resolved from parameters", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: "$param.travel_time",
      initial_value: 0,
      interpolation: "zoh",
      input: { member: "x" },
    });

    gen.generate(
      makeCtx({
        simulationTime: 0,
        parameters: { travel_time: 3 },
        memberValues: new Map([["x", 0]]),
      }),
    );
    gen.generate(
      makeCtx({
        simulationTime: 1,
        parameters: { travel_time: 3 },
        memberValues: new Map([["x", 0]]),
      }),
    );
    gen.generate(
      makeCtx({
        simulationTime: 2,
        parameters: { travel_time: 3 },
        memberValues: new Map([["x", 100]]),
      }),
    );

    expect(
      gen.generate(
        makeCtx({
          simulationTime: 5,
          parameters: { travel_time: 3 },
          memberValues: new Map([["x", 100]]),
        }),
      ),
    ).toBe(100);
  });

  test("ZOH interpolation holds last value", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: 2,
      initial_value: 0,
      interpolation: "zoh",
      input: { member: "x" },
    });

    gen.generate(makeCtx({ simulationTime: 0, memberValues: new Map([["x", 10]]) }));
    gen.generate(makeCtx({ simulationTime: 1, memberValues: new Map([["x", 20]]) }));
    gen.generate(makeCtx({ simulationTime: 2, memberValues: new Map([["x", 30]]) }));

    const val = gen.generate(makeCtx({ simulationTime: 2.5, memberValues: new Map([["x", 35]]) }));
    expect(val).toBe(10);
  });

  test("delays older than the retained history use the oldest retained value", () => {
    const gen = createTransportDelayGenerator({
      type: "transport-delay",
      delay: "$param.travel_time",
      initial_value: 0,
      interpolation: "zoh",
      input: { member: "x" },
    });

    const sample = (t: number, delay: number, input: number) =>
      gen.generate(
        makeCtx({
          simulationTime: t,
          parameters: { travel_time: delay },
          memberValues: new Map([["x", input]]),
        }),
      );
    // Keep the target before the run starts so elapsed time does not trim the history.
    expect(sample(1, 20_000, 7)).toBe(0);
    for (let t = 2; t <= 10_500; t++) {
      expect(sample(t, 20_000, 10)).toBe(0);
    }
    // Target t=1. Its input of 7 is no longer available; the oldest retained input is 10.
    expect(sample(10_501, 10_500, 20)).toBe(10);
  });
});
