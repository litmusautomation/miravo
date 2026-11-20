import { describe, expect, test } from "bun:test";
import { makeCtx } from "../test-ctx.ts";
import { createWeightedSumGenerator } from "../weighted-sum.ts";

describe("Weighted Sum Mixer Generator", () => {
  test("computes weighted output for core numeric combinations", () => {
    const cases: Array<{
      name: string;
      config: Parameters<typeof createWeightedSumGenerator>[0];
      ctx: ReturnType<typeof makeCtx>;
      expected: number;
    }> = [
      {
        name: "bias adds constant offset",
        config: {
          type: "weighted-sum",
          bias: 10,
          terms: [{ weight: 1, input: { member: "x" } }],
          min: null,
          max: null,
        },
        ctx: makeCtx({ memberValues: new Map([["x", 5]]) }),
        expected: 15,
      },
      {
        name: "multiple terms with different weights",
        config: {
          type: "weighted-sum",
          bias: 5,
          terms: [
            { weight: 2, input: { member: "a" } },
            { weight: 0.5, input: { member: "b" } },
          ],
          min: null,
          max: null,
        },
        ctx: makeCtx({
          memberValues: new Map([
            ["a", 10],
            ["b", 20],
          ]),
        }),
        expected: 35,
      },
    ];

    for (const testCase of cases) {
      const gen = createWeightedSumGenerator(testCase.config);
      expect(gen.generate(testCase.ctx)).toBe(testCase.expected);
    }
  });

  test("bias and weights can be resolved from parameters", () => {
    const gen = createWeightedSumGenerator({
      type: "weighted-sum",
      bias: "$param.bias",
      terms: [
        { weight: "$param.a_weight", input: { member: "a" } },
        { weight: "$param.b_weight", input: { member: "b" } },
      ],
      min: null,
      max: null,
    });

    const val = gen.generate(
      makeCtx({
        parameters: {
          bias: 5,
          a_weight: 2,
          b_weight: 0.5,
        },
        memberValues: new Map([
          ["a", 10],
          ["b", 20],
        ]),
      }),
    );

    expect(val).toBe(35);
  });

  test("parameter reference as input", () => {
    const gen = createWeightedSumGenerator({
      type: "weighted-sum",
      bias: 0,
      terms: [{ weight: 1, input: { param: "setpoint" } }],
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ parameters: { setpoint: 99 } }))).toBe(99);
  });

  test("inline nested generator as input", () => {
    const gen = createWeightedSumGenerator({
      type: "weighted-sum",
      bias: 0,
      terms: [
        {
          weight: 1,
          input: {
            generator: {
              type: "step",
              values: [10, 20, 30],
              interval: 1,
            },
          },
        },
      ],
      min: null,
      max: null,
    });

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(10);
    expect(gen.generate(makeCtx({ simulationTime: 1 }))).toBe(20);
    expect(gen.generate(makeCtx({ simulationTime: 2 }))).toBe(30);
  });

  test("clamps to min/max bounds", () => {
    const gen = createWeightedSumGenerator({
      type: "weighted-sum",
      bias: 0,
      terms: [{ weight: 1, input: { member: "x" } }],
      min: -10,
      max: 50,
    });

    expect(gen.generate(makeCtx({ memberValues: new Map([["x", 100]]) }))).toBe(50);

    expect(gen.generate(makeCtx({ memberValues: new Map([["x", -20]]) }))).toBe(-10);
  });

  test("resolves $param.X min and max bounds", () => {
    const gen = createWeightedSumGenerator({
      type: "weighted-sum",
      bias: 0,
      terms: [{ weight: 1, input: { member: "x" } }],
      min: "$param.floor",
      max: "$param.floor * 2",
    });
    const at = (x: number) =>
      gen.generate(makeCtx({ memberValues: new Map([["x", x]]), parameters: { floor: 40 } }));

    expect(at(0)).toBe(40);
    expect(at(60)).toBe(60);
    expect(at(100)).toBe(80);
  });
});
