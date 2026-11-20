import { describe, expect, test } from "bun:test";
import { AssetModelSchema } from "./model-schema.ts";
import { validationModel } from "./model-schema-test-fixtures.ts";

const source = {
  kind: "variable",
  data_type: "Double",
  access: "read",
  generator: { type: "step", values: [1, 2], interval: 10 },
};
const expressionMember = (expression: string, extra: Record<string, unknown> = {}) => ({
  kind: "variable",
  data_type: "Double",
  access: "read",
  generator: { type: "expression", expression, ...extra },
});
const coefficientMember = (factor: string) => ({
  kind: "variable",
  data_type: "Double",
  access: "read",
  generator: { type: "correlated", source: "src", factor, offset: 0 },
});
const model = (members: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  ...validationModel({ src: source, ...members }),
  parameters: { gain: { type: "float", default: 2 }, label: { type: "string", default: "x" } },
  inputs: { feed: { default: 1 } },
  ...extra,
});

interface Issue {
  readonly message: string;
  readonly path: readonly (string | number)[];
}
function issues(input: unknown): Issue[] {
  const result = AssetModelSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((i) => ({
    message: i.message,
    path: i.path as (string | number)[],
  }));
}

describe("expression generator schema", () => {
  test("accepts member, $prev, $param and $port references with min/max", () => {
    const parsed = AssetModelSchema.safeParse(
      model({
        out: expressionMember("max(0, $param.gain * (src - $prev.src)) + $port.feed", {
          min: 0,
          max: "$param.gain * 100",
        }),
      }),
    );
    expect(parsed.success).toBe(true);
  });

  test("a $prev reference to a later member is allowed, like previous_member", () => {
    const parsed = AssetModelSchema.safeParse(
      model({ out: expressionMember("$prev.later"), later: source }),
    );
    expect(parsed.success).toBe(true);
  });

  test("rejects a syntax error at the expression path", () => {
    const found = issues(model({ out: expressionMember("src +") }));
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toEqual(["members", "out", "generator", "expression"]);
    expect(found[0]?.message).toContain("Fix:");
  });

  test("rejects an unknown member at the expression path", () => {
    const found = issues(model({ out: expressionMember("src + ghost") }));
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toEqual(["members", "out", "generator", "expression"]);
    expect(found[0]?.message).toContain('references member "ghost"');
  });

  test("rejects a forward current-tick member reference", () => {
    const found = issues(model({ out: expressionMember("later * 2"), later: source }));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain('"later" which is defined later');
    expect(found[0]?.path).toEqual(["members", "out", "generator", "expression"]);
  });

  test("rejects a self reference but allows $prev of itself", () => {
    expect(issues(model({ out: expressionMember("out + 1") }))).toHaveLength(1);
    expect(issues(model({ out: expressionMember("$prev.out + 1") }))).toHaveLength(0);
  });

  test("rejects an undeclared port and an unknown or non-numeric parameter", () => {
    expect(issues(model({ out: expressionMember("$port.ghost") }))[0]?.message).toContain(
      '"ghost" is not declared',
    );
    expect(issues(model({ out: expressionMember("$param.ghost") }))[0]?.message).toContain(
      'parameter "ghost"',
    );
    expect(issues(model({ out: expressionMember("$param.label") }))[0]?.message).toContain(
      "numeric position",
    );
  });

  test("rejects unknown keys and a missing expression", () => {
    expect(issues(model({ out: expressionMember("1", { extra: true }) })).length).toBeGreaterThan(
      0,
    );
    expect(
      issues(model({ out: { ...expressionMember("1"), generator: { type: "expression" } } }))
        .length,
    ).toBeGreaterThan(0);
  });

  test("nested expression inside a weighted-sum term obeys the same ordering rules", () => {
    const nested = (expression: string) => ({
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "weighted-sum",
        bias: 0,
        terms: [{ weight: 1, input: { generator: { type: "expression", expression } } }],
      },
    });
    expect(issues(model({ out: nested("src * 2") }))).toHaveLength(0);
    expect(issues(model({ out: nested("ghost * 2") }))[0]?.message).toContain('"ghost"');
  });
});

describe("$param coefficient expressions", () => {
  test("accepts multi-operator expressions over literals and $param refs", () => {
    for (const factor of [
      "$param.gain",
      "$param.gain * 2 + 1",
      "($param.gain + 1) / ($param.gain - 3)",
      "max($param.gain, 1) * -2",
    ]) {
      expect(issues(model({ out: coefficientMember(factor) }))).toEqual([]);
    }
  });

  test("rejects a member reference with an actionable message pointing at the expression generator", () => {
    const found = issues(model({ out: coefficientMember("$param.gain * src") }));
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("src");
    expect(found[0]?.message).toContain('use the "expression" generator');
  });

  test("rejects $prev, $port, syntax errors and unknown parameters", () => {
    expect(issues(model({ out: coefficientMember("$prev.src * 2") }))[0]?.message).toContain(
      "$prev.src",
    );
    expect(issues(model({ out: coefficientMember("$port.feed * 2") }))[0]?.message).toContain(
      "$port.feed",
    );
    expect(issues(model({ out: coefficientMember("$param.gain /") }))[0]?.message).toContain(
      "Invalid expression",
    );
    expect(issues(model({ out: coefficientMember("$param.ghost * 2") }))[0]?.message).toContain(
      'parameter "ghost"',
    );
    expect(issues(model({ out: coefficientMember("$param.label * 2") }))[0]?.message).toContain(
      "numeric position",
    );
  });
});

describe("$param initial_value on lag-family generators", () => {
  const lagMember = (initial_value: number | string) => ({
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator: {
      type: "first-order-lag",
      tau: 90,
      initial_value,
      input: { member: "src" },
    },
  });

  test("accepts a $param expression", () => {
    expect(issues(model({ out: lagMember("$param.gain - 4") }))).toEqual([]);
  });

  test("rejects an unknown, non-numeric or member-referencing initial_value", () => {
    expect(issues(model({ out: lagMember("$param.ghost") }))[0]?.message).toContain(
      'parameter "ghost"',
    );
    expect(issues(model({ out: lagMember("$param.label") }))[0]?.message).toContain(
      "numeric position",
    );
    expect(issues(model({ out: lagMember("src + 1") }))[0]?.message).toContain("src");
  });
});
