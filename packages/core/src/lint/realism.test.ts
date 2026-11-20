import { describe, expect, test } from "bun:test";
import type {
  AssetModel,
  GeneratorConfig,
  LeafGeneratorConfig,
  MiravoTemplate,
  ObservationEffectConfig,
} from "@miravo/shared";
import {
  checkFaultRunningGuard,
  checkLifecycleStageJump,
  checkObservationOnReadwrite,
  checkObservationScale,
  checkThermalTau,
  checkTimetableMrnOverlay,
  checkVibrationCoupling,
  runAllRealismRules,
} from "./realism.ts";
import type { ParsedTemplateBundle } from "./types.ts";

describe("realism lint rules", () => {
  test("checkVibrationCoupling warns on vibration without operating refs", () => {
    const diagnostics = checkVibrationCoupling(
      envWithModel({
        vibration_radial: variable(mrn(1.2, 0.1)),
      }),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("Vibration member");
  });

  test("checkThermalTau warns on thermal tags without lag", () => {
    const diagnostics = checkThermalTau(
      envWithModel({
        bearing_temperature: variable({
          type: "correlated",
          source: "speed_feedback",
          factor: 0.02,
          offset: 28,
        }),
        speed_feedback: variable(mrn(1200, 30)),
      }),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.hint).toContain("first-order-lag");
  });

  test("checkTimetableMrnOverlay warns on bare deterministic schedule", () => {
    const diagnostics = checkTimetableMrnOverlay(
      envWithModel({
        batch_profile: variable({
          type: "timetable",
          repeat: true,
          interpolation: "step",
          points: [
            { time: 0, value: 800 },
            { time: 3600, value: 1200 },
          ],
        }),
      }),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("mean-reverting-noise");
  });

  test("checkTimetableMrnOverlay exempts setpoints, demand flags, phase codes and presence flags", () => {
    const schedule = (): GeneratorConfig => ({
      type: "step",
      values: [0, 1, 0, 3],
      interval: 60,
    });
    const diagnostics = checkTimetableMrnOverlay(
      envWithModel({
        speed_setpoint: variable(schedule()),
        clamping_demand: variable(schedule()),
        press_phase: variable(schedule()),
        product_presence_tag: variable(schedule()),
      }),
    );

    expect(diagnostics).toEqual([]);
  });

  test("checkVibrationCoupling accepts vibration derived from a speed-coupled member", () => {
    const diagnostics = checkVibrationCoupling(
      envWithModel({
        speed_feedback: variable(mrn(1450, 10)),
        vibration_baseline: variable({
          type: "correlated",
          source: "speed_feedback",
          factor: 0.0004,
          offset: 0,
        }),
        vibration_radial: variable({
          type: "weighted-sum",
          bias: 0,
          terms: [{ weight: 1, input: { member: "vibration_baseline" } }],
          min: 0,
          max: 20,
        }),
        vibration_axial: variable(mrn(1, 0.1)),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Vibration member "vibration_axial" is not coupled to speed or load.',
    ]);
  });

  test("checkThermalTau lets derived and boundary members inherit inertia", () => {
    const lag: GeneratorConfig = {
      type: "first-order-lag",
      tau: 120,
      initial_value: 20,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "speed_feedback" },
    };
    const diagnostics = checkThermalTau(
      envWithModel({
        speed_feedback: variable(mrn(1200, 30)),
        supply_temp: variable(lag),
        return_temp: variable({
          type: "weighted-sum",
          bias: 0,
          terms: [{ weight: 1, input: { previous_member: "supply_temp" } }],
          min: null,
          max: null,
        }),
        plant_supply_temp: variable({
          type: "weighted-sum",
          bias: 0,
          terms: [{ weight: 1, input: { port: "network_supply_temp" } }],
          min: null,
          max: null,
        }),
        outdoor_air_temp: variable(mrn(20, 1)),
        flue_gas_temp_reference: variable(mrn(200, 5)),
        isolated_temp: variable(mrn(30, 1)),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Thermal member "isolated_temp" has no first-order-lag inertia.',
    ]);
  });

  test("checkThermalTau allows short tau for gas streams but not equipment", () => {
    const lag = (tau: number): GeneratorConfig => ({
      type: "first-order-lag",
      tau,
      initial_value: 20,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "speed_feedback" },
    });
    const diagnostics = checkThermalTau(
      envWithModel({
        speed_feedback: variable(mrn(1200, 30)),
        supply_air_temp: variable(lag(15)),
        exhaust_temperature: variable(lag(30)),
        bearing_temperature: variable(lag(15)),
        flue_gas_temperature: variable(lag(5)),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Thermal member "bearing_temperature" uses first-order-lag tau 15s.',
      'Thermal member "flue_gas_temperature" uses first-order-lag tau 5s.',
    ]);
    expect(diagnostics[0]?.hint).toContain("faster or slower");
  });

  test("checkThermalTau warns on tau slower than the supported range", () => {
    const lag: GeneratorConfig = {
      type: "first-order-lag",
      tau: 9000,
      initial_value: 20,
      gain: 1,
      bias: 0,
      min: null,
      max: null,
      input: { member: "speed_feedback" },
    };
    const diagnostics = checkThermalTau(
      envWithModel({
        speed_feedback: variable(mrn(1200, 30)),
        bearing_temperature: variable(lag),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Thermal member "bearing_temperature" uses first-order-lag tau 9000s.',
    ]);
    expect(diagnostics[0]?.hint).toContain("faster or slower");
    expect(diagnostics[0]?.category).toBe("realism");
  });

  test("checkFaultRunningGuard accepts firing, stage, demand and flow signals", () => {
    const fault = (name: string, condition: string) => ({
      name,
      trigger: { condition, rate_per_hour: 1 },
      effects: { discharge_pressure: { multiplier: 0.8 } },
    });
    const diagnostics = checkFaultRunningGuard(
      envWithModel(
        { discharge_pressure: variable(mrn(3, 0.2)) },
        {
          faults: [
            fault("flame", "firing_rate > 5 AND co_emission > 30"),
            fault("compressor", "compressor_stage > 1.5"),
            fault("clamp", "clamping_demand > 0.5 AND clamp_pressure < 3"),
            fault("valve", "inflow_rate > 0.02"),
            fault("passive", "level_percent > 95"),
          ],
        },
      ),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Fault "passive" condition lacks an operating guard.',
    ]);
  });

  test("checkObservationOnReadwrite errors on command observation effects", () => {
    const diagnostics = checkObservationOnReadwrite(
      envWithModel({
        speed_setpoint: {
          kind: "variable",
          data_type: "Double",
          access: "readwrite",
          observation_effects: [{ type: "white_noise", strength: 0.01 }],
        },
      }),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.severity).toBe("error");
  });

  test("checkLifecycleStageJump warns on >2x adjacent health-dependent means", () => {
    const diagnostics = checkLifecycleStageJump(
      envWithModel(
        {
          vibration_radial: variable({
            type: "health-dependent",
            stages: {
              healthy: mrn(0.5, 0.05),
              early_wear: mrn(2, 0.1),
            },
          }),
        },
        {
          lifecycle: {
            stages: [
              { name: "healthy", duration_hours: [1000, 2000], effects: {} },
              { name: "early_wear", duration_hours: [100, 200], effects: {} },
            ],
          },
        },
      ),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("jumps");
  });

  test("checkObservationScale warns on large eu_range without scale", () => {
    const diagnostics = checkObservationScale(
      envWithModel({
        speed_feedback: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          eu_range: [0, 1800],
          generator: {
            type: "mean-reverting-noise",
            mean: 1200,
            tau: 60,
            sigma: 30,
            min: null,
            max: null,
          },
          observation_effects: [{ type: "white_noise", strength: 0.002 }],
        },
      }),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain("without scale");
  });

  test("checkObservationScale warns on coarse quantize and wide deadband", () => {
    const sensor = (observation_effects: ObservationEffectConfig[]) => ({
      kind: "variable" as const,
      data_type: "Double" as const,
      access: "read" as const,
      eu_range: [0, 100] as [number, number],
      generator: { type: "noise" as const, center: 50, stddev: 1 },
      observation_effects,
    });
    const diagnostics = checkObservationScale(
      envWithModel({
        coarse: sensor([{ type: "quantize", resolution: 2 }]),
        wide: sensor([{ type: "deadband", percent: 6 }]),
        fine: sensor([
          { type: "quantize", bits: 12 },
          { type: "deadband", absolute: 0.5 },
        ]),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Member "coarse" quantize step 2 exceeds 1% of eu_range span 100.',
      'Member "wide" deadband 6 exceeds 5% of eu_range span 100.',
    ]);
  });

  test("checkFaultRunningGuard warns on process fault without running guard", () => {
    const diagnostics = checkFaultRunningGuard(
      envWithModel(
        {
          discharge_pressure: variable(mrn(3, 0.2)),
        },
        {
          faults: [
            {
              name: "cavitation",
              trigger: { condition: "discharge_pressure < 2.5", rate_per_hour: 36 },
              effects: { discharge_pressure: { multiplier: 0.8 } },
            },
          ],
        },
      ),
    );

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.hint).toContain("speed");
  });

  test("checkFaultRunningGuard accepts operating guards inside snake_case member names", () => {
    const diagnostics = checkFaultRunningGuard(
      envWithModel(
        {
          discharge_pressure: variable(mrn(3, 0.2)),
        },
        {
          faults: [
            {
              name: "cavitation",
              trigger: {
                condition: "speed_feedback > 500 AND discharge_pressure < 2.5",
                rate_per_hour: 36,
              },
              effects: { discharge_pressure: { multiplier: 0.8 } },
            },
            {
              name: "fan_trip",
              trigger: { condition: "supply_fan_speed > 20", rate_per_hour: 1 },
              effects: { discharge_pressure: { multiplier: 0.8 } },
            },
          ],
        },
      ),
    );

    expect(diagnostics).toHaveLength(0);
  });

  test("runAllRealismRules returns combined diagnostics", () => {
    const diagnostics = runAllRealismRules(
      envWithModel({
        vibration_radial: variable(mrn(1, 0.1)),
        batch_profile: variable({
          type: "step",
          values: [0, 1000],
          interval: 60,
        }),
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Vibration member "vibration_radial" is not coupled to speed or load.',
      'Scheduled member "batch_profile" repeats with no mean-reverting-noise overlay.',
    ]);
  });
});

describe("runAllRealismRules reporting", () => {
  test("reports one warning per member when several effects trip the same rule", () => {
    const diagnostics = runAllRealismRules(
      envWithModel({
        flow: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          eu_range: [0, 1200],
          generator: { type: "noise", center: 600, stddev: 5 },
          observation_effects: [
            { type: "white_noise", strength: 0.01 },
            { type: "drift", tau: 600, sigma: 0.01 },
          ],
        },
      }),
    );

    expect(diagnostics.map((d) => d.message)).toEqual([
      'Member "flow" has observation_effects on eu_range span 1200 without scale.',
    ]);
  });

  test("uses an absolute file path for models outside the bundle root", () => {
    const env = envWithModel({ vibration_radial: variable(mrn(1.2, 0.1)) });
    const diagnostics = runAllRealismRules({
      ...env,
      bundleRoot: "/tmp/other-bundle",
      models: env.models.map((model) => ({ ...model, path: "/lib/models/test-model.asset.yaml" })),
    });

    expect(diagnostics.map((d) => d.file)).toEqual(["/lib/models/test-model.asset.yaml"]);
  });
});

function envWithModel(
  members: AssetModel["members"],
  overrides: Partial<Pick<AssetModel, "lifecycle" | "faults">> = {},
): ParsedTemplateBundle {
  const model: AssetModel = {
    schema_version: "2",
    model: { name: "test-model" },
    members,
    ...overrides,
  };

  return {
    bundleId: "test-env",
    bundleRoot: "/tmp/test-env",
    entry: {
      path: "/tmp/test-env/test-env.miravo.yaml",
      doc: template(),
    },
    models: [{ path: "/tmp/test-env/test-model.asset.yaml", doc: model }],
  };
}

function template(): MiravoTemplate {
  return {
    kind: "MiravoTemplate",
    version: "1",
    name: "Test Environment",
    areas: [
      {
        name: "area",
        lines: [{ name: "line", assets: [{ model: "test-model", count: 1, variation: 0 }] }],
      },
    ],
  };
}

function variable(generator: GeneratorConfig): AssetModel["members"][string] {
  return {
    kind: "variable",
    data_type: "Double",
    access: "read",
    generator,
  };
}

function mrn(mean: number, sigma: number): LeafGeneratorConfig {
  return {
    type: "mean-reverting-noise",
    mean,
    tau: 120,
    sigma,
    min: null,
    max: null,
  };
}
