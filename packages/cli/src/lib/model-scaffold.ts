import {
  AssetModelSchema,
  type EngineeringUnit,
  MiravoError,
  type VariableMemberSchema,
} from "@miravo/shared";
import type { z } from "zod";

type ScaffoldMember = z.input<typeof VariableMemberSchema>;

function sensor(
  unit: EngineeringUnit,
  range: [number, number],
  generator: ScaffoldMember["generator"],
): ScaffoldMember {
  return {
    kind: "variable",
    data_type: "Double",
    access: "read",
    unit,
    eu_range: range,
    generator,
  };
}

function rotatingMembers(packaging: boolean): Record<string, ScaffoldMember> {
  const ratedSpeed = packaging ? 120 : 1500;
  return {
    speed: sensor("rpm", [0, 1800], {
      type: "slew-rate-limiter",
      rate_up: 300,
      rate_down: 500,
      initial_value: ratedSpeed,
      min: 0,
      max: 1800,
      input: {
        generator: {
          type: "gate",
          enabled_member: "run_command",
          disabled_value: 0,
          input: { generator: { type: "expression", expression: String(ratedSpeed) } },
        },
      },
    }),
    motor_current: sensor("A", [0, 30], {
      type: "correlated",
      source: "speed",
      factor: 12 / ratedSpeed,
      offset: 0,
    }),
    bearing_vibration: sensor("mm/s", [0, 20], {
      type: "weighted-sum",
      min: 0,
      max: 20,
      terms: [
        { weight: 0.7 / ratedSpeed, input: { member: "speed" } },
        { weight: 0.03, input: { member: "motor_current" } },
      ],
    }),
    ...(packaging
      ? {
          reject_rate: sensor("%", [0, 100], {
            type: "gate",
            enabled_member: "run_command",
            disabled_value: 0,
            input: {
              generator: {
                type: "mean-reverting-noise",
                mean: 0.5,
                tau: 60,
                sigma: 0.1,
                initial_value: 0.5,
                min: 0,
                max: 2,
              },
            },
          }),
        }
      : {
          bearing_temperature: sensor("degC", [20, 150], {
            type: "first-order-lag",
            tau: 120,
            initial_value: 50,
            gain: 30 / ratedSpeed,
            bias: 20,
            min: 20,
            max: 100,
            input: { member: "speed" },
          }),
        }),
  };
}

function thermalMembers(): Record<string, ScaffoldMember> {
  return {
    setpoint: {
      kind: "variable",
      data_type: "Double",
      access: "readwrite",
      unit: "degC",
      eu_range: [20, 250],
      default: 180,
    },
    fuel_flow: sensor("m3/h", [0, 30], {
      type: "gate",
      enabled_member: "run_command",
      disabled_value: 0,
      input: { generator: { type: "expression", expression: "12" } },
    }),
    temperature: sensor("degC", [20, 250], {
      type: "first-order-lag",
      tau: 300,
      initial_value: 180,
      min: 20,
      max: 250,
      input: {
        generator: {
          type: "expression",
          expression: "20 + (setpoint - 20) * min(1, fuel_flow / 12)",
        },
      },
    }),
    exhaust_temperature: sensor("degC", [20, 400], {
      type: "first-order-lag",
      tau: 30,
      initial_value: 260,
      gain: 20,
      bias: 20,
      min: 20,
      max: 400,
      input: { member: "fuel_flow" },
    }),
  };
}

export function makeKindModel(modelName: string, kind: string): z.input<typeof AssetModelSchema> {
  if (kind !== "rotating" && kind !== "thermal" && kind !== "packaging") {
    throw new MiravoError(
      `Unknown model kind "${kind}".`,
      "Use --kind rotating, --kind thermal, or --kind packaging.",
    );
  }
  const conditionMember = kind === "thermal" ? "exhaust_temperature" : "bearing_vibration";
  const faultName =
    kind === "thermal" ? "burner_wear" : kind === "packaging" ? "drive_jam" : "bearing_wear";
  const wearEffect = kind === "thermal" ? { offset: 10 } : { multiplier: 1.25 };
  const scaffold = {
    schema_version: "2",
    model: {
      name: modelName,
      description: `Lean ${kind} scaffold. Rename and tune for your machine.`,
    },
    members: {
      run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      ...(kind === "thermal" ? thermalMembers() : rotatingMembers(kind === "packaging")),
    },
    lifecycle: {
      running_member: "run_command",
      stages: [
        { name: "healthy", duration_hours: [3000, 5000], effects: {} },
        {
          name: "early_wear",
          duration_hours: [1000, 1500],
          effects: { [conditionMember]: wearEffect },
        },
        {
          name: "degraded",
          duration_hours: [600, 1000],
          effects: { [conditionMember]: kind === "thermal" ? { offset: 20 } : { multiplier: 1.5 } },
        },
        {
          name: "advanced_wear",
          duration_hours: [200, 400],
          effects: {
            [conditionMember]: kind === "thermal" ? { offset: 30 } : { multiplier: 1.75 },
          },
        },
        {
          name: "critical",
          duration_hours: [100, 200],
          effects: { [conditionMember]: kind === "thermal" ? { offset: 40 } : { multiplier: 2 } },
        },
      ],
    },
    faults: [
      {
        name: faultName,
        production_effect: "stop",
        trigger: { lifecycle_stage: "critical", rate_per_hour: 0.05 },
        precursor: { duration_s: 1800, effects: { [conditionMember]: wearEffect } },
        effects: {
          [kind === "thermal" ? "fuel_flow" : "speed"]: { multiplier: 0 },
          [conditionMember]: kind === "thermal" ? { offset: 60 } : { multiplier: 3 },
        },
      },
    ],
    methods: { Maintain: { runtime: { type: "reset-lifecycle" } } },
  } satisfies z.input<typeof AssetModelSchema>;
  AssetModelSchema.parse(scaffold);
  return scaffold;
}
