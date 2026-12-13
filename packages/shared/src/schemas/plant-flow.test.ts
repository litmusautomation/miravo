import { describe, expect, test } from "bun:test";
import { MiravoTemplateSchema } from "./template.ts";

type Spec = Record<string, unknown>;

const SOURCE: Spec = {
  id: "src",
  mode: "batch",
  stations: ["a1"],
  cycle_s: 5,
  emit: 1,
  unit: "kg",
};
const NEXT: Spec = {
  id: "next",
  mode: "batch",
  stations: ["b1"],
  from: ["src"],
  buffer: { capacity: 10 },
  cycle_s: 5,
  unit: "kg",
};

const flowOf = (overrides: Spec = {}, stations = ["a1", "b1"]): Spec => ({
  name: "plant",
  products: [{ code: "A", id: 1, name: "Alpha", lot_prefix: "AL" }],
  schedule: [{ product: "A", lots: 1 }],
  stages: [
    { ...SOURCE, stations: [stations[0]] },
    { ...NEXT, stations: [stations[1]] },
  ],
  ...overrides,
});

const templateOf = (flows: Spec[]): unknown => ({
  kind: "MiravoTemplate",
  version: "1",
  name: "t",
  areas: [
    {
      name: "area",
      lines: [{ name: "line", assets: ["a1", "b1", "a2", "b2"].map((id) => ({ model: "m", id })) }],
    },
  ],
  flows,
});

function messages(flows: Spec[]): string {
  const result = MiravoTemplateSchema.safeParse(templateOf(flows));
  return result.success ? "" : result.error.issues.map((i) => i.message).join("\n");
}

describe("plant-flow schema rejects what the engine would ignore, overwrite or choke on", () => {
  test("a valid flow parses", () => {
    expect(messages([flowOf()])).toBe("");
  });

  test("duplicate product codes", () => {
    const products = [
      { code: "A", id: 1, name: "Alpha", lot_prefix: "AL" },
      { code: "A", id: 2, name: "Alpha 2", lot_prefix: "AM" },
    ];
    expect(messages([flowOf({ products })])).toContain("Product codes repeat. Fix:");
  });

  test("a buffer or product filter on the source stage", () => {
    const source = { ...SOURCE, buffer: { capacity: 5 }, products: ["A"] };
    const found = messages([flowOf({ stages: [source, NEXT] })]);
    expect(found).toContain("Source stage 'src' has no input buffer");
    expect(found).toContain("Source stage 'src' makes every scheduled product");
  });

  test("scrap_rate on a hold", () => {
    const { cycle_s: _cycle, ...rest } = NEXT;
    const hold = { ...rest, mode: "hold", dwell_s: 60, capacity: 10, scrap_rate: 0.1 };
    expect(messages([flowOf({ stages: [SOURCE, hold] })])).toContain("Hold 'next' scraps nothing");
    expect(messages([flowOf({ stages: [SOURCE, { ...hold, scrap_rate: 0 }] })])).toBe("");
  });

  test("a rate stage with more than one station", () => {
    const { cycle_s: _cycle, ...rest } = NEXT;
    const rate = { ...rest, mode: "rate", rate_per_min: 60 };
    expect(messages([flowOf({ stages: [SOURCE, rate] })])).toBe("");
    expect(messages([flowOf({ stages: [SOURCE, { ...rate, stations: ["b1", "b2"] }] })])).toContain(
      "Rate stage 'next' lists 2 stations. A rate stage runs one station; model parallel lines as sibling stages with the same 'from'.",
    );
  });

  test("duplicate flow names", () => {
    expect(messages([flowOf(), flowOf({}, ["a2", "b2"])])).toContain(
      "Flow name 'plant' repeats. Fix:",
    );
  });

  test("schedule and seed lot counts beyond 10 000", () => {
    const schedule = [{ product: "A", lots: 1_000_000_000 }];
    expect(messages([flowOf({ schedule })])).toContain("campaign is at most 10000 lots");
    const seeded = { ...NEXT, buffer: { capacity: 10, seed: { lots: 10_001, units_per_lot: 1 } } };
    expect(messages([flowOf({ stages: [SOURCE, seeded] })])).toContain("at most 10000 lots");
  });
});
