import { describe, expect, test } from "bun:test";
import { type AssetModel, AssetModelSchema, MiravoTemplateSchema } from "@miravo/shared";
import { validateTemplateLifecycle } from "./template-lifecycle.ts";

const MACHINE = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "machine" },
  members: {
    speed: { kind: "variable", data_type: "Double", access: "read", default: 1 },
    wear: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "integrator",
        initial_value: 0,
        gain: 1,
        bias_rate: 0,
        min: 0,
        max: 100,
        wrap: false,
        input: { member: "speed" },
      },
    },
    hours: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "integrator",
        initial_value: 0,
        gain: 1,
        bias_rate: 0,
        min: 0,
        max: 1e6,
        wrap: false,
        input: { member: "speed" },
      },
    },
  },
  lifecycle: {
    hours_member: "hours",
    stages: [
      { name: "healthy", duration_hours: [10, 10], effects: {} },
      { name: "worn", duration_hours: [10, 10], effects: {} },
    ],
  },
});
const MODELS = new Map<string, AssetModel>([["machine", MACHINE]]);

function issues(maintenance: Record<string, unknown>, resets: string[]) {
  const template = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "t",
    shifts: {
      pattern: [{ days: ["mon"], start: "06:00", end: "14:00" }],
      changeovers: [{ station: "m", every_parts: 10, minutes: 5, resets }],
    },
    areas: [
      {
        name: "a",
        lines: [
          {
            name: "l",
            assets: [{ model: "machine", id: "m", maintenance }],
            flow: { source: "unlimited", stations: [{ asset: "m", ideal_cycle_s: 10 }] },
          },
        ],
      },
    ],
  });
  return validateTemplateLifecycle(template, MODELS, "t.miravo.yaml").map((i) => i.message);
}

describe("validateTemplateLifecycle", () => {
  test("accepts a known restores_to stage and a generated member reset", () => {
    expect(issues({ interval_hours: 5, restores_to: "worn" }, ["wear"])).toEqual([]);
  });

  test("refuses an unknown restores_to, a non-generated reset and the hour meter", () => {
    const messages = issues({ interval_hours: 5, restores_to: "nope" }, ["speed", "hours"]);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toContain('restores_to "nope" is not a lifecycle stage');
    expect(messages[1]).toContain('resets "speed"');
    expect(messages[2]).toContain('resets "hours"');
  });
});
