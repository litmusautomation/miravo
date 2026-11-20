import { describe, expect, test } from "bun:test";
import { GeneratorConfigError } from "@miravo/shared";
import { createExpressionGenerator } from "../expression.ts";
import { makeCtx } from "../test-ctx.ts";

type Config = Parameters<typeof createExpressionGenerator>[0];
const config = (expression: string, extra: Partial<Config> = {}): Config => ({
  type: "expression",
  expression,
  min: null,
  max: null,
  ...extra,
});

describe("Expression generator", () => {
  test("combines member, $prev, $param and $port references over several ticks", () => {
    const gen = createExpressionGenerator(
      config("$param.gain * (flow - $prev.flow) + $port.offset"),
      "m",
      "out",
    );
    const flows = [10, 13, 13, 20];
    const prev = [10, 10, 13, 13];
    const expected = [0 + 5, 6 + 5, 0 + 5, 14 + 5];
    flows.forEach((flow, i) => {
      const ctx = makeCtx({
        tick: i + 1,
        parameters: { gain: 2 },
        memberValues: new Map([["flow", flow]]),
        previousProcessValues: new Map([["flow", prev[i] ?? 0]]),
        inputPorts: new Map([["offset", 5]]),
      });
      expect(gen.generate(ctx)).toBe(expected[i] ?? Number.NaN);
    });
  });

  test("Boolean members read as 0/1", () => {
    const gen = createExpressionGenerator(config("100 * running + 5"), "m", "out");
    const on = makeCtx({ memberValues: new Map([["running", true]]) });
    const off = makeCtx({ memberValues: new Map([["running", false]]) });
    expect(gen.generate(on)).toBe(105);
    expect(gen.generate(off)).toBe(5);
  });

  test("clamps to numeric and $param min/max bounds", () => {
    const gen = createExpressionGenerator(
      config("x * 10", { min: 0, max: "$param.cap * 2" }),
      "m",
      "out",
    );
    const at = (x: number) =>
      gen.generate(makeCtx({ parameters: { cap: 50 }, memberValues: new Map([["x", x]]) }));
    expect(at(-3)).toBe(0);
    expect(at(4)).toBe(40);
    expect(at(30)).toBe(100);
  });

  test("guarded division keeps a zero denominator finite", () => {
    const gen = createExpressionGenerator(config("q / max(dt, 1)"), "m", "flow");
    const at = (q: number, dt: number) =>
      gen.generate(
        makeCtx({
          memberValues: new Map([
            ["q", q],
            ["dt", dt],
          ]),
        }),
      );
    expect(at(0, 0)).toBe(0);
    expect(at(90, 30)).toBe(3);
    expect(at(90, 0)).toBe(90);
  });

  test("unguarded division by zero throws an actionable error", () => {
    const gen = createExpressionGenerator(config("q / dt"), "m", "flow");
    const ctx = makeCtx({
      memberValues: new Map([
        ["q", 5],
        ["dt", 0],
      ]),
    });
    expect(() => gen.generate(ctx)).toThrow(GeneratorConfigError);
    try {
      gen.generate(ctx);
    } catch (error) {
      expect((error as GeneratorConfigError).fix).toContain("max(..., 0.001)");
    }
  });

  test("sqrt of a negative difference throws unless guarded with max(..., 0)", () => {
    const ctx = makeCtx({ inputPorts: new Map([["dp", -2]]) });
    const unguarded = createExpressionGenerator(config("sqrt($port.dp)"), "m", "flow");
    expect(() => unguarded.generate(ctx)).toThrow(GeneratorConfigError);
    try {
      unguarded.generate(ctx);
    } catch (error) {
      expect((error as GeneratorConfigError).fix).toContain("max(..., 0)");
    }
    const guarded = createExpressionGenerator(config("sqrt(max($port.dp, 0))"), "m", "flow");
    expect(guarded.generate(ctx)).toBe(0);
  });

  test.each([
    ["a missing member", "ghost + 1", makeCtx(), 'member "ghost" not found', "defined earlier"],
    ["a missing previous member", "$prev.ghost", makeCtx(), "$prev.ghost", "initial/default"],
    ["a missing parameter", "$param.ghost", makeCtx(), "$param.ghost", "parameters section"],
    ["a missing port", "$port.ghost", makeCtx(), "$port.ghost", "inputs section"],
    [
      "a non-numeric member",
      "label + 1",
      makeCtx({ memberValues: new Map([["label", "hot"]]) }),
      "non-numeric",
      "numeric or Boolean",
    ],
  ])("%s throws GeneratorConfigError with a fix", (_name, expression, ctx, message, fix) => {
    const gen = createExpressionGenerator(config(expression), "m", "out");
    const error = (() => {
      try {
        gen.generate(ctx);
      } catch (thrown) {
        return thrown;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(GeneratorConfigError);
    expect((error as GeneratorConfigError).message).toContain(message);
    expect((error as GeneratorConfigError).fix).toContain(fix);
  });

  test("a syntax error throws at creation, not at tick time", () => {
    expect(() => createExpressionGenerator(config("1 +"), "m", "out")).toThrow(
      GeneratorConfigError,
    );
  });
});
