import { describe, expect, test } from "bun:test";
import type { AssetModel, InputBindings, MiravoTemplate } from "@miravo/shared";
import { MiravoTemplateSchema } from "@miravo/shared";
import { validateTemplateInputs } from "./template-inputs.ts";

const MOTOR: AssetModel = {
  schema_version: "2",
  model: { name: "motor" },
  members: {
    power: { kind: "variable", data_type: "Double", access: "read", default: 1 },
    state: { kind: "variable", data_type: "String", access: "read", default: "on" },
  },
};

const METER: AssetModel = {
  schema_version: "2",
  model: { name: "meter" },
  inputs: { load: { default: 0 } },
  members: { total: { kind: "variable", data_type: "Double", access: "read", default: 0 } },
};

const MODELS = new Map<string, AssetModel>([
  ["motor", MOTOR],
  ["meter", METER],
]);

function rawTemplate(load: unknown): unknown {
  return {
    kind: "MiravoTemplate",
    version: "1",
    name: "t",
    areas: [
      {
        name: "a",
        lines: [
          {
            name: "l",
            assets: [
              { model: "motor", id: "motor-001" },
              { model: "motor", id: "motor-002" },
              { model: "meter", id: "meter-001", inputs: { load } },
            ],
          },
        ],
      },
    ],
  };
}

const templateOf = (load: unknown): MiravoTemplate => MiravoTemplateSchema.parse(rawTemplate(load));

const validate = (load: unknown) =>
  validateTemplateInputs(templateOf(load), MODELS, "t.miravo.yaml");

describe("summing input ports in template validation", () => {
  test("a list of valid bindings and a single binding both pass", () => {
    const two: InputBindings = [
      { asset: "motor-001", member: "power" },
      { asset: "motor-002", member: "power" },
    ];
    expect(validate(two)).toEqual([]);
    expect(validate({ asset: "motor-001", member: "power" })).toEqual([]);
  });

  test("a bad element names its index in the path", () => {
    const issues = validate([
      { asset: "motor-001", member: "power" },
      { asset: "ghost", member: "power" },
      { asset: "motor-002", member: "nope" },
      { asset: "motor-002", member: "state" },
    ]);
    expect(issues).toHaveLength(3);
    expect(issues[0]?.message).toContain("assets[2].inputs.load[1]:");
    expect(issues[0]?.message).toContain('source asset "ghost" is not an asset id');
    expect(issues[1]?.message).toContain("inputs.load[2]:");
    expect(issues[1]?.message).toContain('has no member "nope"');
    expect(issues[2]?.message).toContain("inputs.load[3]:");
    expect(issues[2]?.message).toContain('data_type "String"');
    expect(issues[0]?.fix).toContain("inputs.load[1].asset");
    expect(issues[1]?.fix).toContain("inputs.load[2].member");
    expect(issues.every((i) => i.severity === "error" && i.fix.length > 0)).toBe(true);
  });

  test("a single binding keeps the unindexed path", () => {
    const issues = validate({ asset: "ghost", member: "power" });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("assets[2].inputs.load:");
    expect(issues[0]?.fix).toContain("inputs.load.asset");
  });

  test("the schema takes 2 to 64 bindings and rejects an empty, one-element or oversized list", () => {
    const binding = { asset: "motor-001", member: "power" };
    const parses = (load: unknown) => MiravoTemplateSchema.safeParse(rawTemplate(load)).success;
    expect(parses(Array.from({ length: 64 }, () => binding))).toBe(true);
    expect(parses(Array.from({ length: 65 }, () => binding))).toBe(false);
    expect(parses([binding])).toBe(false);
    expect(parses([])).toBe(false);
  });
});

describe("plant-flow station members in template validation", () => {
  const flowTemplate = (member: string): MiravoTemplate =>
    MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "t",
      areas: [
        {
          name: "a",
          lines: [
            {
              name: "l",
              assets: [
                { model: "motor", id: "motor-001" },
                { model: "motor", id: "room-001" },
                {
                  model: "meter",
                  id: "meter-001",
                  inputs: { load: { asset: "room-001", member } },
                },
              ],
            },
          ],
        },
      ],
      flows: [
        {
          name: "f",
          products: [{ code: "p", id: 1, name: "P", lot_prefix: "P" }],
          schedule: [{ product: "p", lots: 1 }],
          stages: [
            { id: "src", mode: "batch", stations: ["motor-001"], cycle_s: 10, emit: 1, unit: "u" },
            {
              id: "cure",
              mode: "hold",
              stations: ["room-001"],
              from: ["src"],
              buffer: { capacity: 4 },
              dwell_s: 100,
              capacity: 4,
              unit: "u",
            },
          ],
        },
      ],
    });
  const run = (member: string) =>
    validateTemplateInputs(flowTemplate(member), MODELS, "t.miravo.yaml");

  test("a hold station's injected numeric member binds", () => {
    expect(run("units_held")).toEqual([]);
    expect(run("good_count")).toEqual([]);
  });

  test("an injected string member is refused as non-numeric", () => {
    const issues = run("lot_id");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain('data_type "String"');
  });

  test("a member of no kind is refused and the hint names the station members", () => {
    const issues = run("units_hel");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.fix).toContain("plant-flow station members");
  });

  test("a hold-only member is refused on a station that is not a hold", () => {
    const template = flowTemplate("units_held");
    const bound = template.areas[0]?.lines[0]?.assets[2];
    if (bound?.inputs) bound.inputs["load"] = { asset: "motor-001", member: "units_held" };
    expect(validateTemplateInputs(template, MODELS, "t.miravo.yaml")).toHaveLength(1);
  });
});
