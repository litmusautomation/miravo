import { expect, test } from "bun:test";
import { MiravoTemplateSchema } from "../schemas/template.ts";
import { scopeTemplateAssetIds, writtenAssetIds } from "./template-scope.ts";

const template = MiravoTemplateSchema.parse({
  kind: "MiravoTemplate",
  version: "1",
  name: "plant",
  areas: [
    {
      name: "area",
      lines: [
        {
          name: "line",
          assets: [
            { model: "press", id: "press-001" },
            { model: "pump", id: "plant-pump-001" },
            {
              model: "tank",
              id: "tank-001",
              inputs: { draw: { asset: "press-001", member: "flow" } },
            },
            {
              model: "meter",
              id: "meter-001",
              inputs: {
                load: [
                  { asset: "press-001", member: "power" },
                  { asset: "plant-pump-001", member: "power", medium: "water" },
                  { asset: "tank-001", member: "power", pipe: false },
                ],
              },
            },
            { model: "motor", count: 2 },
          ],
          flow: { source: "unlimited", stations: [{ asset: "press-001", ideal_cycle_s: 10 }] },
        },
      ],
    },
  ],
  shifts: {
    pattern: [{ days: ["mon"], start: "06:00", end: "14:00" }],
    changeovers: [{ every_parts: 100, minutes: 5, station: "press-001" }],
  },
  pipes: [{ from: "plant-pump-001", to: "tank-001", medium: "water" }],
});

test("every explicit id and every reference to it carries the template id once", () => {
  const scoped = scopeTemplateAssetIds(template, "plant");
  const line = scoped.areas[0]?.lines[0];
  expect(line?.assets.map((a) => a.id)).toEqual([
    "plant-press-001",
    "plant-pump-001",
    "plant-tank-001",
    "plant-meter-001",
    undefined,
  ]);
  expect(line?.assets[2]?.inputs?.["draw"]).toEqual({ asset: "plant-press-001", member: "flow" });
  expect(line?.flow?.stations[0]?.asset).toBe("plant-press-001");
  expect(scoped.shifts?.changeovers[0]?.station).toBe("plant-press-001");
  expect(scoped.pipes).toEqual([{ from: "plant-pump-001", to: "plant-tank-001", medium: "water" }]);
});

test("a summing port has every element scoped and its other fields kept", () => {
  const meter = scopeTemplateAssetIds(template, "plant").areas[0]?.lines[0]?.assets[3];
  expect(meter?.inputs?.["load"]).toEqual([
    { asset: "plant-press-001", member: "power" },
    { asset: "plant-pump-001", member: "power", medium: "water" },
    { asset: "plant-tank-001", member: "power", pipe: false },
  ]);
});

test("written ids map each scoped id back to the id the template wrote", () => {
  expect([...writtenAssetIds(template, "plant")]).toEqual([
    ["plant-press-001", "press-001"],
    ["plant-pump-001", "plant-pump-001"],
    ["plant-tank-001", "tank-001"],
    ["plant-meter-001", "meter-001"],
  ]);
});

test("plant-flow stations are scoped like every other reference", () => {
  const withFlow = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "plant",
    areas: [
      {
        name: "area",
        lines: [
          {
            name: "line",
            assets: [
              { model: "mixer", id: "mixer-001" },
              { model: "coater", id: "plant-coater-001" },
            ],
          },
        ],
      },
    ],
    flows: [
      {
        name: "gel",
        products: [{ code: "p1", id: 1, name: "Patch", lot_prefix: "KP" }],
        schedule: [{ product: "p1", lots: 1 }],
        stages: [
          { id: "mix", mode: "batch", stations: ["mixer-001"], cycle_s: 60, unit: "kg" },
          {
            id: "coat",
            mode: "batch",
            from: ["mix"],
            stations: ["plant-coater-001"],
            buffer: { capacity: 2 },
            cycle_s: 60,
            unit: "roll",
          },
        ],
      },
    ],
  });
  const stages = scopeTemplateAssetIds(withFlow, "plant").flows?.[0]?.stages;
  expect(stages?.map((s) => s.stations)).toEqual([["plant-mixer-001"], ["plant-coater-001"]]);
  expect(stages?.[1]?.from).toEqual(["mix"]);
});
