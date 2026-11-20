import { AssetModelSchema, type MiravoTemplate, MiravoTemplateSchema } from "@miravo/shared";
import { createEngine } from "../engine.ts";

export function fixture(
  multiplier = 1,
  reverse = false,
  shifts?: MiravoTemplate["shifts"],
  scrap = 0,
  cycles: readonly number[] = [10, 10, 10],
  buffer: { capacity: number; initial: number } = { capacity: 2, initial: 1 },
  cycleCv = 0,
  stationA: Record<string, unknown> = {},
) {
  const engine = createEngine({
    factoryName: "line-test",
    seed: 17,
    timeMultiplier: multiplier,
    persistence: { enabled: false },
  });
  const model = AssetModelSchema.parse({
    schema_version: "2",
    model: { name: "machine" },
    members: {
      run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      temperature: { kind: "variable", data_type: "Double", access: "read", default: 20 },
      motor_speed: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "gate",
          enabled_member: "run_command",
          disabled_value: 0,
          input: { generator: { type: "step", values: [100], interval: 100 } },
        },
      },
      wear: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: {
          type: "integrator",
          initial_value: 0,
          gain: 0.01,
          bias_rate: 0,
          min: 0,
          max: 1000,
          wrap: false,
          input: { member: "motor_speed" },
        },
      },
    },
    lifecycle: {
      running_member: "run_command",
      stages: [
        { name: "healthy", duration_hours: [10000, 10000], effects: {} },
        { name: "worn", duration_hours: [10000, 10000], effects: {}, scrap_rate_add: 1 },
      ],
    },
    faults: [
      { name: "stop", trigger: { rate_per_hour: 0 }, effects: {}, production_effect: "stop" },
      {
        name: "slow",
        trigger: { rate_per_hour: 0 },
        effects: {},
        production_effect: { derate: 0.5 },
      },
      {
        name: "scrap",
        trigger: { rate_per_hour: 0 },
        effects: {},
        production_effect: { scrap: 1 },
      },
    ],
  });
  engine.runtime.registerModel(model);
  const ids = reverse ? ["c", "b", "a"] : ["a", "b", "c"];
  const template = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "test",
    ...(shifts ? { shifts } : {}),
    areas: [
      {
        name: "area",
        lines: [
          {
            name: "line",
            assets: ids.map((id) => ({ model: "machine", id })),
            flow: {
              source: "unlimited",
              stations: ["a", "b", "c"].map((asset, i) => ({
                asset,
                ideal_cycle_s: cycles[i] ?? 10,
                scrap_rate: scrap,
                cycle_cv: cycleCv,
                buffer_after: buffer,
                ...(asset === "a" ? stationA : {}),
              })),
            },
          },
        ],
      },
    ],
  });
  engine.runtime.lines.configure(template);
  for (const id of ids) engine.runtime.spawn("machine", 1, { assetName: id });
  engine.runtime.lines.step(0, 0, []);
  return engine;
}
