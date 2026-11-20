import { describe, expect, test } from "bun:test";
import type { GeneratorContext } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createSeededRNG } from "../rng.ts";
import { createCorrelatedGenerator } from "./correlated.ts";

function makeContext(
  rng: ReturnType<typeof createSeededRNG>,
  overrides: Partial<GeneratorContext> = {},
): GeneratorContext {
  return {
    tick: 1,
    simulationTime: 1,
    parameters: {},
    memberValues: new Map([["rpm", 1500]]),
    previousProcessValues: new Map(),
    inputPorts: new Map(),
    lifecycleStage: "normal",
    activeFaults: new Set(),
    rng,
    dt: 1,
    ...overrides,
  };
}

describe("createCorrelatedGenerator", () => {
  test("flow correlates with rpm: factor=0.067 over 50 ticks", () => {
    const rng = createSeededRNG(42);
    const generator = createCorrelatedGenerator(
      { type: "correlated", source: "rpm", factor: 0.067, offset: 0 },
      "test-pump",
      "flow",
    );

    const results: number[] = [];
    const rpmValue = 1500;

    for (let i = 0; i < 50; i++) {
      const context = makeContext(rng, {
        tick: i + 1,
        simulationTime: i + 1,
        memberValues: new Map([["rpm", rpmValue]]),
      });

      const value = generator.generate(context);
      expect(typeof value).toBe("number");
      results.push(value as number);
    }

    for (const val of results) {
      expect(val).toBeCloseTo(100.5);
    }
  });

  test("non-zero offset shifts the correlated value", () => {
    const rng = createSeededRNG(42);
    const offset = 50;
    const generator = createCorrelatedGenerator(
      { type: "correlated", source: "rpm", factor: 0.067, offset },
      "test-pump",
      "flow",
    );

    const value = generator.generate(makeContext(rng)) as number;
    expect(value).toBeCloseTo(150.5);
  });

  test("resolves factor and offset from parameters", () => {
    const rng = createSeededRNG(42);
    const generator = createCorrelatedGenerator(
      {
        type: "correlated",
        source: "rpm",
        factor: "$param.flow_factor",
        offset: "$param.flow_offset",
      },
      "test-pump",
      "flow",
    );

    expect(
      generator.generate(makeContext(rng, { parameters: { flow_factor: 0.067, flow_offset: 10 } })),
    ).toBeCloseTo(110.5);
  });

  test("throws when parameter reference is missing", () => {
    const rng = createSeededRNG(42);
    const generator = createCorrelatedGenerator(
      {
        type: "correlated",
        source: "rpm",
        factor: "$param.flow_factor",
        offset: 0,
      },
      "test-pump",
      "flow",
    );

    expect(() => generator.generate(makeContext(rng))).toThrow();
  });

  test("throws when source member is missing", () => {
    const generator = createCorrelatedGenerator(
      { type: "correlated", source: "rpm", factor: 0.067, offset: 0 },
      "test-pump",
      "flow",
    );

    const rng = createSeededRNG(42);

    expect(() => generator.generate(makeContext(rng, { memberValues: new Map() }))).toThrow(
      GeneratorConfigError,
    );
  });
});
