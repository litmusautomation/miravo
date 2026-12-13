import { describe, expect, test } from "bun:test";
import { resolveWaterIds } from "../src/floor/layouts/water-treatment/assets";

const at = (area: string, line: string, id: string) => [
  "municipal-water",
  "north-plant",
  area,
  line,
  id,
];
const asset = (id: string, model: string, area: string, line: string) => ({
  id,
  model,
  browsePath: at(area, line, id),
});
const PLANT = [
  asset("wt-pump-001", "centrifugal-pump", "intake", "raw-inlet"),
  asset("wt-pump-002", "centrifugal-pump", "intake", "raw-inlet"),
  asset("wt-tank-001", "storage-tank", "intake", "raw-inlet"),
  asset("wt-comp-001", "air-compressor", "treatment", "aeration"),
  asset("wt-pump-003", "water-treatment-skid", "treatment", "chemical-dosing"),
  asset("wt-motor-001", "ac-induction-motor", "treatment", "mixing"),
  asset("wt-pump-004", "centrifugal-pump", "treatment", "clarifier"),
  asset("wt-tank-002", "storage-tank", "treatment", "clarifier"),
  asset("wt-tank-003", "storage-tank", "distribution", "clear-well"),
  asset("wt-pump-005", "centrifugal-pump", "distribution", "distribution-pumps"),
  asset("wt-pump-006", "centrifugal-pump", "distribution", "distribution-pumps"),
];
const resolve = (assets: typeof PLANT, owned = assets.map((a) => a.id)) =>
  resolveWaterIds({ template: { assetIds: owned }, assets, line: undefined });

describe("water treatment resolution", () => {
  test("the duty pump is the lower id however the engine orders the list", () => {
    const result = resolve([...PLANT].reverse());
    expect(result.status === "ready" && [result.ids.rawPumpA, result.ids.distPumpA]).toEqual([
      "wt-pump-001",
      "wt-pump-005",
    ]);
  });

  test("a pump in the wrong line is not taken for the one that belongs there", () => {
    const moved = PLANT.map((a) =>
      a.id === "wt-pump-004" ? asset(a.id, a.model, "treatment", "chemical-dosing") : a,
    );
    expect(resolve(moved).status).toBe("mismatch");
  });

  test("assets of another template do not count", () => {
    expect(resolve(PLANT, ["wt-pump-001"]).status).toBe("mismatch");
  });

  test("a role that runs another model is a mismatch", () => {
    const wrong = PLANT.map((a) =>
      a.id === "wt-motor-001" ? { ...a, model: "centrifugal-pump" } : a,
    );
    expect(resolve(wrong).status).toBe("mismatch");
  });
});
