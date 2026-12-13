import { describe, expect, test } from "bun:test";
import {
  collectExpressionRefs,
  type ExpressionResolver,
  ExpressionSyntaxError,
  evaluateExpression,
  parseExpression,
} from "./expression.ts";

const lookup = (table: Readonly<Record<string, number>>, name: string): number => {
  const value = table[name];
  if (value === undefined) throw new Error(`missing ${name}`);
  return value;
};
const resolver: ExpressionResolver = {
  member: (name) => lookup({ a: 10, b: 4, x_1: 3, min: 1 }, name),
  previous: (name) => lookup({ a: 7 }, name),
  param: (name) => lookup({ p: 2 }, name),
  port: (name) => lookup({ feed: 50 }, name),
};
const run = (src: string): number => evaluateExpression(parseExpression(src), resolver);

describe("expression parser: arithmetic", () => {
  test.each([
    ["1 + 2 * 3", 7],
    ["(1 + 2) * 3", 9],
    ["10 - 4 - 3", 3],
    ["100 / 5 / 2", 10],
    ["2 * 3 + 4 * 5", 26],
    ["-2 * 3", -6],
    ["- -4", 4],
    ["+5 - -5", 10],
    ["2 - -3", 5],
    ["1.163 * 10", 11.63],
    [".5 + .25", 0.75],
    ["10-4", 6],
    ["a-b", 6],
    ["a*b/x_1", 40 / 3],
  ])("%s = %p", (src, expected) => {
    expect(run(src)).toBeCloseTo(expected, 10);
  });

  test("whitespace is optional", () => {
    expect(run("a+b*2")).toBe(18);
    expect(run("  a  +  b *  2 ")).toBe(18);
  });

  test("hyphenated text parses as subtraction of two members", () => {
    expect(parseExpression("a-b")).toEqual({
      kind: "binary",
      op: "-",
      left: { kind: "member", name: "a" },
      right: { kind: "member", name: "b" },
    });
  });
});

describe("expression parser: references and functions", () => {
  test("each reference form resolves through its own resolver method", () => {
    expect(run("a")).toBe(10);
    expect(run("$prev.a")).toBe(7);
    expect(run("$param.p")).toBe(2);
    expect(run("$port.feed")).toBe(50);
    expect(run("a + $prev.a * $param.p - $port.feed")).toBe(10 + 14 - 50);
  });

  test("min, max and clamp", () => {
    expect(run("min(3, 1, 2)")).toBe(1);
    expect(run("max(3, 1, 2)")).toBe(3);
    expect(run("max(0, a - 20)")).toBe(0);
    expect(run("clamp(15, 0, 10)")).toBe(10);
    expect(run("clamp(-5, 0, 10)")).toBe(0);
    expect(run("clamp(5, 0, 10)")).toBe(5);
    expect(run("min(a, b) * max(1, 2 + 1)")).toBe(12);
  });

  test("sqrt and pow", () => {
    expect(run("sqrt(16)")).toBe(4);
    expect(run("pow(50, 0.5 - 1)")).toBeCloseTo(0.141421, 6);
    expect(run("2 * sqrt($port.feed / $param.p)")).toBe(10);
  });

  test("floor rounds towards minus infinity, so x - floor(x) is a sawtooth", () => {
    expect(run("floor(2.7)")).toBe(2);
    expect(run("floor(0 - 0.2)")).toBe(-1);
    expect(run("7.25 - floor(7.25)")).toBeCloseTo(0.25, 9);
  });

  test("a bare name that matches a function name is a member when not called", () => {
    expect(parseExpression("min")).toEqual({ kind: "member", name: "min" });
  });

  test("collectExpressionRefs groups every reference kind", () => {
    const refs = collectExpressionRefs(
      parseExpression("max(a, $prev.b) * $param.p / $port.feed + a - $param.q"),
    );
    expect([...refs.members]).toEqual(["a"]);
    expect([...refs.previousMembers]).toEqual(["b"]);
    expect([...refs.params]).toEqual(["p", "q"]);
    expect([...refs.ports]).toEqual(["feed"]);
  });
});

describe("expression parser: rejection with actionable errors", () => {
  const fails = (src: string, message: string): ExpressionSyntaxError => {
    try {
      parseExpression(src);
    } catch (error) {
      expect(error).toBeInstanceOf(ExpressionSyntaxError);
      const syntax = error as ExpressionSyntaxError;
      expect(syntax.message).toContain(message);
      expect(syntax.fix.length).toBeGreaterThan(10);
      return syntax;
    }
    throw new Error(`expected "${src}" to be rejected`);
  };

  test("arbitrary code is rejected", () => {
    fails("process.exit()", 'unexpected character "."');
    fails("constructor.constructor('return 1')()", 'unexpected character "."');
    fails("a; b", 'unexpected character ";"');
  });

  test("unknown functions are rejected, including prototype names", () => {
    fails("log(4)", 'unknown function "log"');
    fails("constructor(1)", 'unknown function "constructor"');
    fails("toString(1)", 'unknown function "toString"');
  });

  test("wrong arity names the function", () => {
    fails("min(1)", "min() called with 1 argument");
    fails("max(1)", "max() called with 1 argument");
    fails("floor(1, 2)", "floor() called with 2 arguments");
    fails("clamp(1, 2)", "clamp() called with 2 arguments");
    fails("clamp(1, 2, 3, 4)", "clamp() called with 4 arguments");
    fails("sqrt(1, 2)", "sqrt() called with 2 arguments");
    fails("pow(2)", "pow() called with 1 argument");
  });

  test("unknown reference prefixes and malformed references are rejected", () => {
    fails("$foo.x", 'unknown reference prefix "$foo"');
    fails("$param", '"$param" must be followed by ".NAME"');
    fails("$param.", '"$param" must be followed by ".NAME"');
    fails("$param.1x", '"$param" must be followed by ".NAME"');
  });

  test("trailing garbage and dangling operators are rejected with a column", () => {
    expect(fails("1 + 2 3", "after a complete expression").column).toBe(7);
    fails("a b", 'unexpected name "b"');
    expect(fails("1 +", "ended where a value was expected").column).toBe(4);
    fails("(1 + 2", 'expected ")"');
    fails("1 + * 2", 'unexpected "*"');
    fails("", "ended where a value was expected");
    fails("2x", 'unexpected name "x"');
  });
});
