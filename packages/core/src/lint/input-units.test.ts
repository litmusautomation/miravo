import { describe, expect, test } from "bun:test";
import type { AssetModel, MiravoTemplate } from "@miravo/shared";
import { checkInputBindingUnits } from "./input-units.ts";
import type { ParsedTemplateBundle } from "./types.ts";

const tower: AssetModel = {
  schema_version: "2",
  model: { name: "tower" },
  members: {
    condenser_water_flow: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "m3/h",
      generator: { type: "noise", center: 100, stddev: 1 },
    },
  },
};

const pump: AssetModel = {
  schema_version: "2",
  model: { name: "pump" },
  inputs: {
    flow_demand_lps: { default: 0, unit: "L/s" },
    flow_demand_m3h: { default: 0, unit: "m3/h" },
  },
  members: {},
};

function bundle(port: string): ParsedTemplateBundle {
  const doc: MiravoTemplate = {
    kind: "MiravoTemplate",
    version: "1",
    name: "Plant",
    areas: [
      {
        name: "area",
        lines: [
          {
            name: "line",
            assets: [
              { id: "ct-001", model: "tower", count: 1, variation: 0 },
              {
                id: "cwp-001",
                model: "pump",
                count: 1,
                variation: 0,
                inputs: { [port]: { asset: "ct-001", member: "condenser_water_flow" } },
              },
            ],
          },
        ],
      },
    ],
  };
  return {
    bundleId: "plant",
    bundleRoot: "/tmp/plant",
    entry: { path: "/tmp/plant/plant.miravo.yaml", doc },
    models: [
      { path: "/tmp/plant/tower.asset.yaml", doc: tower },
      { path: "/tmp/plant/pump.asset.yaml", doc: pump },
    ],
  };
}

describe("checkInputBindingUnits", () => {
  test("warns when the port unit differs from the source member unit", () => {
    const [diagnostic, ...rest] = checkInputBindingUnits(bundle("flow_demand_lps"));
    expect(rest).toHaveLength(0);
    expect(diagnostic?.severity).toBe("warning");
    expect(diagnostic?.file).toBe("plant.miravo.yaml");
    expect(diagnostic?.message).toBe(
      'Input "flow_demand_lps" of "cwp-001" (L/s) is bound to "ct-001.condenser_water_flow" (m3/h).',
    );
  });

  test("stays quiet when the units match", () => {
    expect(checkInputBindingUnits(bundle("flow_demand_m3h"))).toEqual([]);
  });
});
