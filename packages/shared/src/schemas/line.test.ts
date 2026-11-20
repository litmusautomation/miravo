import { expect, test } from "bun:test";
import { FaultSchema, LifecycleStageSchema } from "./asset-model.ts";
import { MiravoTemplateSchema } from "./template.ts";

function template(ids: readonly string[], refs: readonly string[], count = 1) {
  return {
    kind: "MiravoTemplate",
    version: "1",
    name: "line",
    areas: [
      {
        name: "area",
        lines: [
          {
            name: "line",
            assets: ids.map((id) => ({ id, model: "machine", count })),
            flow: {
              source: "unlimited",
              stations: refs.map((asset) => ({
                asset,
                ideal_cycle_s: 10,
                buffer_after: { capacity: 2 },
              })),
            },
          },
        ],
      },
    ],
  };
}
test("production effect and stage scrap boundaries", () => {
  const fault = { name: "fault", trigger: { rate_per_hour: 0 }, effects: {} };
  for (const production_effect of ["stop", { derate: 1 }, { scrap: 0 }, { scrap: 1 }])
    expect(FaultSchema.safeParse({ ...fault, production_effect }).success).toBe(true);
  for (const production_effect of [
    "pause",
    { derate: 0 },
    { derate: 1.1 },
    { scrap: -0.1 },
    { scrap: 1.1 },
  ])
    expect(FaultSchema.safeParse({ ...fault, production_effect }).success).toBe(false);
  expect(
    LifecycleStageSchema.safeParse({
      name: "wear",
      duration_hours: [1, 1],
      effects: {},
      scrap_rate_add: -0.1,
    }).success,
  ).toBe(false);
});

test("station ids are explicit, unique, local and singular", () => {
  expect(MiravoTemplateSchema.safeParse(template(["a", "b"], ["a", "b"])).success).toBe(true);
  for (const input of [
    template(["a"], ["unknown"]),
    template(["a"], ["a", "a"]),
    template(["a", "a"], ["a"]),
    template(["a"], ["a"], 2),
  ]) {
    const result = MiravoTemplateSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.message).toContain("Fix:");
  }
  const input = template(["a"], ["b"]);
  const other = template(["b"], ["b"]).areas[0]?.lines[0];
  if (!other) throw new Error("Missing test line");
  input.areas[0]?.lines.push({ ...other, name: "other" });
  expect(MiravoTemplateSchema.safeParse(input).success).toBe(false);
});
