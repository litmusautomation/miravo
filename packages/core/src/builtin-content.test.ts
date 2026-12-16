import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetModelSchema, type DiscoveredTemplate, MiravoTemplateSchema } from "@miravo/shared";
import {
  discoverModels,
  discoverTemplates,
  loadAssetModel,
  loadTemplate,
  validateFullTemplate,
} from "./config-loader.ts";
import { createEngine } from "./engine.ts";

const templateBundlesDir = resolve(import.meta.dir, "..", "..", "content", "templates");
const modelsDir = resolve(import.meta.dir, "..", "..", "content", "models");
const stressDir = resolve(import.meta.dir, "..", "..", "..", "tests", "fixtures", "stress");

function modelPath(name: string): string {
  return resolve(modelsDir, `${name}.asset.yaml`);
}

interface ModelExpectation {
  readonly file: string;
  readonly name: string;
  readonly memberCount: number;
  readonly methodCount: number;
  readonly faultCount: number;
  readonly lifecycleStageCount: number;
  readonly requiredMembers: readonly string[];
}

const MODELS: readonly ModelExpectation[] = [
  {
    file: "centrifugal-pump.asset.yaml",
    name: "centrifugal-pump",
    memberCount: 26,
    methodCount: 6,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "flow_rate",
      "speed_feedback",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "ac-induction-motor.asset.yaml",
    name: "ac-induction-motor",
    memberCount: 22,
    methodCount: 5,
    faultCount: 4,
    lifecycleStageCount: 3,
    requiredMembers: [
      "running",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "air-compressor.asset.yaml",
    name: "air-compressor",
    memberCount: 24,
    methodCount: 5,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "header_pressure",
      "discharge_flow",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "belt-conveyor.asset.yaml",
    name: "belt-conveyor",
    memberCount: 25,
    methodCount: 5,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
      "product_present_entry",
      "product_present_exit",
    ],
  },
  {
    file: "hot-water-boiler.asset.yaml",
    name: "hot-water-boiler",
    memberCount: 39,
    methodCount: 4,
    faultCount: 3,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
      "circulation_pump_running",
      "primary_flow_lpm",
      "heat_delivered_kw",
    ],
  },
  {
    file: "hvac-rtu.asset.yaml",
    name: "hvac-rtu",
    memberCount: 39,
    methodCount: 5,
    faultCount: 3,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "occupied",
      "occupied_fraction",
      "cooling_request_kw",
      "heating_request_kw",
      "compressor_stage1_active",
      "compressor_stage2_active",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "storage-tank.asset.yaml",
    name: "storage-tank",
    memberCount: 35,
    methodCount: 4,
    faultCount: 5,
    lifecycleStageCount: 3,
    requiredMembers: [
      "fill_command",
      "transfer_lps",
      "available_lps",
      "draw_rate_lps",
      "spill_lps",
      "running",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
      "inlet_pump_running",
      "level_switch_high",
    ],
  },
  {
    file: "diesel-generator.asset.yaml",
    name: "diesel-generator",
    memberCount: 34,
    methodCount: 4,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "start_request",
      "ready",
      "air_demand_cfm",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "cnc-spindle.asset.yaml",
    name: "cnc-spindle",
    memberCount: 30,
    methodCount: 3,
    faultCount: 6,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "cooling_demand_kw",
      "coolant_run_inhibit",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "hydraulic-press.asset.yaml",
    name: "hydraulic-press",
    memberCount: 25,
    methodCount: 3,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "clamp_active",
      "air_demand_cfm",
      "stroke_position",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "industrial-robot.asset.yaml",
    name: "industrial-robot",
    memberCount: 31,
    methodCount: 4,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "battery_soc_pct",
      "packed_total",
      "air_demand_cfm",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "cleanroom-zone.asset.yaml",
    name: "cleanroom-zone",
    memberCount: 80,
    methodCount: 6,
    faultCount: 7,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "door_open",
      "differential_pressure",
      "boundary_dp_pa",
      "makeup_flow_m3h",
      "recirculation_m3h",
      "air_changes_per_hour",
      "particle_count_0_5um",
      "particle_count_5um",
      "excursion_count",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "heat-substation.asset.yaml",
    name: "heat-substation",
    memberCount: 52,
    methodCount: 3,
    faultCount: 3,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "primary_supply_temp",
      "network_return_temp",
      "pipe_elapsed_s",
      "line_loss_kw",
      "delta_t",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "cold-room.asset.yaml",
    name: "cold-room",
    memberCount: 47,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "room_temperature",
      "product_temperature",
      "door_open",
      "defrost_active",
      "frost_level",
      "refrigeration_duty",
      "temperature_alarm",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "dry-room.asset.yaml",
    name: "dry-room",
    memberCount: 54,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "room_dew_point",
      "room_moisture_ppm",
      "supply_dew_point",
      "regen_air_temperature",
      "wheel_rpm",
      "room_pressure",
      "dew_point_alarm",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "variable-frequency-drive.asset.yaml",
    name: "variable-frequency-drive",
    memberCount: 25,
    methodCount: 5,
    faultCount: 4,
    lifecycleStageCount: 3,
    requiredMembers: [
      "running",
      "output_frequency",
      "output_speed_rpm",
      "output_current",
      "dc_bus_voltage",
      "heatsink_temp",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "flow-control-valve.asset.yaml",
    name: "flow-control-valve",
    memberCount: 38,
    methodCount: 3,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "flowing",
      "position_command",
      "travel_pct",
      "position_feedback_pct",
      "flow_rate",
      "differential_pressure_bar",
      "cavitation_index",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "industrial-chiller.asset.yaml",
    name: "industrial-chiller",
    memberCount: 42,
    methodCount: 3,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "compressor_active",
      "flow_demand_lpm",
      "cooling_service_pu",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "cooling-tower.asset.yaml",
    name: "cooling-tower",
    memberCount: 45,
    methodCount: 5,
    faultCount: 5,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "supply_temp",
      "return_temp",
      "approach_k",
      "fan_speed_pct",
      "basin_level_pct",
      "conductivity_us_cm",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "rotary-die-cutter.asset.yaml",
    name: "rotary-die-cutter",
    memberCount: 26,
    methodCount: 5,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "pouching-machine.asset.yaml",
    name: "pouching-machine",
    memberCount: 26,
    methodCount: 6,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "cartoner.asset.yaml",
    name: "cartoner",
    memberCount: 37,
    methodCount: 6,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "case-packer.asset.yaml",
    name: "case-packer",
    memberCount: 38,
    methodCount: 5,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "dispensing-booth.asset.yaml",
    name: "dispensing-booth",
    memberCount: 23,
    methodCount: 4,
    faultCount: 3,
    lifecycleStageCount: 5,
    requiredMembers: ["running", "downflow_velocity", "hepa_filter_dp", "scale_net_weight"],
  },
  {
    file: "process-kettle.asset.yaml",
    name: "process-kettle",
    memberCount: 23,
    methodCount: 4,
    faultCount: 3,
    lifecycleStageCount: 5,
    requiredMembers: ["running", "batch_phase", "product_temperature", "agitator_speed"],
  },
  {
    file: "vacuum-planetary-mixer.asset.yaml",
    name: "vacuum-planetary-mixer",
    memberCount: 28,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: ["running", "batch_phase", "vacuum_pressure", "planetary_speed"],
  },
  {
    file: "slot-die-coater.asset.yaml",
    name: "slot-die-coater",
    memberCount: 26,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: ["running", "line_speed", "coat_weight_measured", "roll_diameter"],
  },
  {
    file: "curing-room.asset.yaml",
    name: "curing-room",
    memberCount: 44,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "room_temperature",
      "heater_output_kw",
      "cooling_valve_pct",
      "circulation_fan_running",
      "excursion_alarm",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "purified-water-system.asset.yaml",
    name: "purified-water-system",
    memberCount: 30,
    methodCount: 4,
    faultCount: 4,
    lifecycleStageCount: 5,
    requiredMembers: [
      "running",
      "conductivity_uscm",
      "toc_ppb",
      "loop_velocity_ms",
      "tank_level_pct",
      "availability_state",
      "fault_active",
      "fault_count",
      "active_fault_code",
      "lifecycle_stage",
      "health_state",
    ],
  },
  {
    file: "automatic-switchgear.asset.yaml",
    name: "automatic-switchgear",
    memberCount: 40,
    methodCount: 0,
    faultCount: 0,
    lifecycleStageCount: 0,
    requiredMembers: ["grid_available", "grid_closed", "island_closed", "served_kw", "unserved_kw"],
  },
  {
    file: "building-controls.asset.yaml",
    name: "building-controls",
    memberCount: 7,
    methodCount: 0,
    faultCount: 0,
    lifecycleStageCount: 0,
    requiredMembers: ["occupancy_override", "occupancy_pu", "ventilation_rpm", "floor_1_load_kw"],
  },
  {
    file: "inspection-marker.asset.yaml",
    name: "inspection-marker",
    memberCount: 18,
    methodCount: 1,
    faultCount: 1,
    lifecycleStageCount: 0,
    requiredMembers: [
      "inspecting",
      "marked_serial_seq",
      "mark_count",
      "reject_total",
      "last_result",
    ],
  },
  {
    file: "thermal-buffer.asset.yaml",
    name: "thermal-buffer",
    memberCount: 17,
    methodCount: 0,
    faultCount: 0,
    lifecycleStageCount: 0,
    requiredMembers: [
      "liquid_temperature",
      "network_return_temp",
      "standing_loss_kw",
      "net_heat_kw",
    ],
  },
  {
    file: "water-treatment-skid.asset.yaml",
    name: "water-treatment-skid",
    memberCount: 17,
    methodCount: 3,
    faultCount: 1,
    lifecycleStageCount: 0,
    requiredMembers: ["running", "dose_mg_l", "treatment_feed_lps", "municipal_demand_m3h"],
  },
  {
    file: "utility-meter.asset.yaml",
    name: "utility-meter",
    memberCount: 33,
    methodCount: 0,
    faultCount: 0,
    lifecycleStageCount: 0,
    requiredMembers: ["power_kw", "energy_kwh", "flow_m3h", "fault_active", "health_state"],
  },
  {
    file: "weather-station.asset.yaml",
    name: "weather-station",
    memberCount: 26,
    methodCount: 0,
    faultCount: 0,
    lifecycleStageCount: 0,
    requiredMembers: [
      "dry_bulb_temp",
      "relative_humidity",
      "wind_speed_ms",
      "solar_irradiance_w_m2",
      "fault_active",
      "health_state",
    ],
  },
  {
    file: "dock-counter.asset.yaml",
    name: "dock-counter",
    memberCount: 31,
    methodCount: 0,
    faultCount: 1,
    lifecycleStageCount: 0,
    requiredMembers: [
      "door_open",
      "trailer_present",
      "cases_counted",
      "cases_scanned_cpm",
      "no_read_count",
      "fault_active",
      "health_state",
    ],
  },
  {
    file: "compressed-air-system.asset.yaml",
    name: "compressed-air-system",
    memberCount: 18,
    methodCount: 1,
    faultCount: 3,
    lifecycleStageCount: 0,
    requiredMembers: [
      "header_pressure",
      "receiver_pressure",
      "dew_point_degc",
      "leak_flow",
      "total_demand_cfm",
      "filter_dp_bar",
      "lead_unit",
      "fault_active",
      "health_state",
    ],
  },
];

describe("Built-in models", () => {
  for (const expected of MODELS) {
    test(`${expected.name} loads with correct metadata`, async () => {
      const model = await loadAssetModel(modelPath(expected.name));

      expect(model.model.name).toBe(expected.name);
      const description = model.model.description;
      if (typeof description !== "string") {
        throw new Error(`Expected ${expected.name} to declare a description.`);
      }
      expect(description.length).toBeGreaterThan(0);
      expect(Object.keys(model.members).length).toBe(expected.memberCount);
      expect(Object.keys(model.methods ?? {}).length).toBe(expected.methodCount);
      expect(model.faults?.length ?? 0).toBe(expected.faultCount);

      const stageCount = model.lifecycle?.stages.length ?? 0;
      expect(stageCount).toBe(expected.lifecycleStageCount);

      for (const memberName of expected.requiredMembers) {
        const member = model.members[memberName];
        expect(member?.kind === "variable" || member?.kind === "property").toBe(true);
        expect(typeof member?.data_type).toBe("string");
      }
    });
  }

  test("every built-in lifecycle accrues wear only while running, except the passive tank", async () => {
    const passive = new Set(["storage-tank"]);
    for (const expected of MODELS) {
      const model = await loadAssetModel(modelPath(expected.name));
      if (!model.lifecycle) continue;
      const member = model.lifecycle.running_member;
      if (passive.has(expected.name)) {
        expect(member).toBeUndefined();
        continue;
      }
      expect(model.members[member ?? ""]?.data_type).toBe("Boolean");
    }
  });

  test("cnc-spindle stops accruing operating hours while its station is off shift", async () => {
    const engine = createEngine({
      factoryName: "wear-test",
      seed: 3,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(await loadAssetModel(modelPath("cnc-spindle")));
    engine.runtime.lines.configure(
      MiravoTemplateSchema.parse({
        kind: "MiravoTemplate",
        version: "1",
        name: "wear",
        shifts: {
          start: "mon 06:00",
          timezone_offset_h: 0,
          pattern: [{ days: ["mon"], start: "06:00", end: "06:03" }],
        },
        areas: [
          {
            name: "area",
            lines: [
              {
                name: "line",
                assets: [{ model: "cnc-spindle", id: "cnc-001" }],
                flow: {
                  source: "unlimited",
                  stations: [{ asset: "cnc-001", ideal_cycle_s: 10 }],
                },
              },
            ],
          },
        ],
      }),
    );
    engine.runtime.spawn("cnc-spindle", 1, { assetName: "cnc-001" });
    engine.runtime.lines.step(0, 0, []);
    const cnc = engine.runtime.getAssets().get("cnc-001");
    if (!cnc) throw new Error("cnc-001 missing");

    for (let i = 0; i < 150; i++) engine.scheduler.tick();
    expect(cnc.members.get("state_label")?.value).toBe("running");
    expect(cnc.operatingHours).toBeGreaterThan(100 / 3600);

    for (let i = 0; i < 50; i++) engine.scheduler.tick();
    expect(cnc.members.get("state_label")?.value).toBe("off_shift");
    const atShiftEnd = cnc.operatingHours;
    for (let i = 0; i < 250; i++) engine.scheduler.tick();
    expect(cnc.operatingHours).toBe(atShiftEnd);
  });

  test("heat-substation delivers less than demand when the primary supply collapses", async () => {
    const engine = createEngine({
      factoryName: "heat-test",
      seed: 5,
      timeMultiplier: 1,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(await loadAssetModel(modelPath("heat-substation")));
    engine.runtime.registerModel(
      AssetModelSchema.parse({
        schema_version: "2",
        model: { name: "plant" },
        members: {
          supply: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            generator: {
              type: "timetable",
              interpolation: "step",
              points: [
                { time: 0, value: 90 },
                { time: 1200, value: 50 },
              ],
            },
          },
        },
      }),
    );
    engine.runtime.spawn("plant", 1, { assetName: "plant-001" });
    engine.runtime.spawn("heat-substation", 1, {
      assetName: "sub-001",
      inputBindings: { network_supply_temp: { asset: "plant-001", member: "supply" } },
    });
    const sub = engine.runtime.getAssets().get("sub-001");
    if (!sub) throw new Error("sub-001 missing");
    const read = (name: string) => Number(sub.members.get(name)?.value);

    for (let i = 0; i < 1100; i++) engine.scheduler.tick();
    expect(read("primary_supply_temp")).toBeGreaterThan(85);
    expect(read("heat_delivered_kw")).toBeGreaterThan(0.99 * read("heat_demand_kw"));
    const healthySupply = read("secondary_supply_temp");

    for (let i = 0; i < 3000; i++) engine.scheduler.tick();
    expect(read("primary_supply_temp")).toBeLessThan(55);
    expect(read("heat_delivered_kw")).toBeLessThan(0.5 * read("heat_demand_kw"));
    expect(read("secondary_supply_temp")).toBeLessThan(healthySupply - 5);
  });

  test("getAssetDetails carries names, live member values with units and input bindings", async () => {
    const engine = createEngine({
      factoryName: "details-test",
      seed: 3,
      persistence: { enabled: false },
    });
    engine.runtime.registerModel(await loadAssetModel(modelPath("air-compressor")));
    engine.runtime.registerModel(await loadAssetModel(modelPath("hydraulic-press")));
    engine.runtime.spawn("air-compressor", 1, { assetName: "compressor-001" });
    engine.runtime.spawn("hydraulic-press", 1, {
      assetName: "press-001",
      inputBindings: {
        supply_air_pressure: { asset: "compressor-001", member: "header_pressure" },
      },
    });
    for (let i = 0; i < 5; i++) engine.scheduler.tick();

    const details = engine.getAssetDetails();
    const press = details.find((d) => d.id === "press-001");
    const compressor = details.find((d) => d.id === "compressor-001");
    expect(details.map((d) => d.id).sort()).toEqual(["compressor-001", "press-001"]);
    expect(press?.name).toBe("press-001");
    expect(press?.inputs).toEqual([
      {
        port: "supply_air_pressure",
        asset: "compressor-001",
        member: "header_pressure",
        flow: "in",
        medium: "air",
      },
    ]);
    expect(compressor?.inputs).toEqual([]);

    const live = engine.runtime.getAssets().get("compressor-001");
    const header = compressor?.members.find((m) => m.name === "header_pressure");
    expect(header).toEqual({
      name: "header_pressure",
      value: live?.members.get("header_pressure")?.value as number,
      quality: "good",
      unit: "bar",
      kind: "variable",
      dataType: "Double",
      range: [0, 20],
    });
    expect(compressor?.display).toEqual({
      headline: ["header_pressure", "discharge_flow", "motor_current"],
    });
    expect(compressor?.members.map((m) => m.name)).toEqual([...(live?.members.keys() ?? [])]);
  });

  test("hvac-rtu mixed air default weights sum to 1.0", async () => {
    const model = await loadAssetModel(modelPath("hvac-rtu"));
    const mixedAir = model.members["mixed_air_temp"];
    expect(mixedAir?.kind).toBe("variable");
    if (mixedAir?.kind !== "variable") {
      throw new Error("Expected mixed_air_temp to be a variable member.");
    }
    expect(mixedAir["generator"]?.type).toBe("weighted-sum");
    if (mixedAir["generator"]?.type !== "weighted-sum") {
      throw new Error("Expected mixed_air_temp to use weighted-sum generator.");
    }

    const outdoor = mixedAir["generator"].terms[0];
    const returnAir = mixedAir["generator"].terms[1];
    expect(outdoor?.weight).toBe("$param.outdoor_air_fraction");
    expect(returnAir?.weight).toBe("$param.return_air_fraction");

    const outdoorDefault = model.parameters?.["outdoor_air_fraction"];
    const returnDefault = model.parameters?.["return_air_fraction"];
    expect(outdoorDefault?.type).toBe("float");
    expect(returnDefault?.type).toBe("float");
    if (outdoorDefault?.type !== "float" || returnDefault?.type !== "float") return;

    expect(outdoorDefault.default + returnDefault.default).toBeCloseTo(1, 10);
  });

  test("storage-tank high-level switch thresholds are parameterized", async () => {
    const model = await loadAssetModel(modelPath("storage-tank"));
    const highSwitch = model.members["level_switch_high_tag"];
    expect(highSwitch?.kind).toBe("variable");
    if (highSwitch?.kind !== "variable") {
      throw new Error("Expected level_switch_high_tag to be a variable member.");
    }
    expect(highSwitch["generator"]?.type).toBe("hysteresis-relay");
    if (highSwitch["generator"]?.type !== "hysteresis-relay") {
      throw new Error("Expected level_switch_high_tag to use hysteresis-relay generator.");
    }

    expect(highSwitch["generator"].on_threshold).toBe("$param.level_high_pct");
    expect(highSwitch["generator"].off_threshold).toBe("$param.level_low_pct");
  });
});

interface TemplateExpectation {
  readonly file: string;
  readonly dir: string;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly areaCount: number;
  readonly assetAssignmentCount: number;
}

const TEMPLATES: readonly TemplateExpectation[] = [
  {
    file: "smart-factory.miravo.yaml",
    dir: resolve(templateBundlesDir, "smart-factory"),
    id: "smart-factory",
    name: "Smart Factory",
    description:
      "Serial machining line: CNC → unload robot → transfer through wash → press → inspection and marking → packing robot, with shared utilities and a tote AMR.",
    areaCount: 2,
    assetAssignmentCount: 11,
  },
  {
    file: "water-treatment.miravo.yaml",
    dir: resolve(templateBundlesDir, "water-treatment"),
    id: "water-treatment",
    name: "Water Treatment Plant",
    description:
      "Municipal water treatment with redundant intake pumps, aeration blower, chemical dosing, clarification, and clean-water distribution. Intake pumps are high-hours, distribution pumps recently replaced.",
    areaCount: 3,
    assetAssignmentCount: 11,
  },
  {
    file: "commercial-building.miravo.yaml",
    dir: resolve(templateBundlesDir, "commercial-building"),
    id: "commercial-building",
    name: "Commercial Building BMS",
    description:
      "Three office floors share weather, occupancy controls, chilled and hot water plants, and common ventilation. Electric and gas meters track consumption. The standby diesel exercises on an isolated load bank.",
    areaCount: 4,
    assetAssignmentCount: 18,
  },
  {
    file: "backup-power.miravo.yaml",
    dir: resolve(templateBundlesDir, "backup-power"),
    id: "backup-power",
    name: "Backup Power Facility",
    description:
      "Data center open-transition emergency bus: two 800 kW duty sets plus reserve, shared day fuel, start air and redundant chilled water for one hall. Write switchgear-001.grid_available false to lose utility power.",
    areaCount: 4,
    assetAssignmentCount: 13,
  },
  {
    file: "district-heating.miravo.yaml",
    dir: resolve(templateBundlesDir, "district-heating"),
    id: "district-heating",
    name: "District Heating",
    description:
      "City district heating: three staged gas boilers, a sealed 100 m³ accumulator, primary and trunk pumps, and four customer substations with seasonal demand and different pipe delays.",
    areaCount: 3,
    assetAssignmentCount: 12,
  },
  {
    file: "pharma-cleanroom.miravo.yaml",
    dir: resolve(templateBundlesDir, "pharma-cleanroom"),
    id: "pharma-cleanroom",
    name: "Pharma Cleanroom",
    description:
      "GMP sterile suite: four pressure-controlled rooms, two make-up air units, duty/standby chilled water and boiler heat for humidification.",
    areaCount: 3,
    assetAssignmentCount: 12,
  },
  {
    file: "proveit-kestrel-pharma.miravo.yaml",
    dir: resolve(templateBundlesDir, "proveit-kestrel-pharma"),
    id: "proveit-kestrel-pharma",
    name: "ProveIt Kestrel Pharma",
    description:
      "Hydrogel pain-relief patch plant (ProveIt! 2027 Kestrel): 400 kg gel batches through mixing, coating, 144 h of curing, die cutting and packing with lot traceability, QA release and plant utilities.",
    areaCount: 7,
    assetAssignmentCount: 28,
  },
  {
    file: "stress-5k.miravo.yaml",
    dir: stressDir,
    id: "stress-5k",
    name: "Stress Benchmark 5K",
    description: "Stress benchmark ~5k stream tags/s at 1s tick.",
    areaCount: 1,
    assetAssignmentCount: 8,
  },
  {
    file: "stress-10k.miravo.yaml",
    dir: stressDir,
    id: "stress-10k",
    name: "Stress Benchmark 10K",
    description: "Stress benchmark ~10k stream tags/s at 1s tick.",
    areaCount: 1,
    assetAssignmentCount: 8,
  },
  {
    file: "stress-50k.miravo.yaml",
    dir: stressDir,
    id: "stress-50k",
    name: "Stress Benchmark 50K",
    description: "Stress benchmark ~50k stream tags/s at 1s tick.",
    areaCount: 1,
    assetAssignmentCount: 8,
  },
  {
    file: "stress-100k.miravo.yaml",
    dir: stressDir,
    id: "stress-100k",
    name: "Stress Benchmark 100K",
    description:
      "Stress benchmark ~100k stream tags/s at 1s tick. Scale brokers or adapter limits for sustained runs.",
    areaCount: 1,
    assetAssignmentCount: 8,
  },
];

describe("Built-in templates", () => {
  for (const expected of TEMPLATES) {
    test(`${expected.name} loads with correct structure`, async () => {
      const template = await loadTemplate(resolve(expected.dir, expected.file));

      expect(template.name).toBe(expected.name);
      expect(template.description).toBe(expected.description);
      expect(template.areas.length).toBe(expected.areaCount);

      let totalAssignments = 0;
      for (const area of template.areas) {
        for (const line of area.lines) {
          totalAssignments += line.assets.length;
        }
      }
      expect(totalAssignments).toBe(expected.assetAssignmentCount);
    });

    test(`${expected.name} passes full cross-validation`, async () => {
      const templatePath = resolve(expected.dir, expected.file);
      const result = await validateFullTemplate(templatePath, [expected.dir, modelsDir]);

      expect(result.valid).toBe(true);
      expect(result.issues.filter((i) => i.severity === "error")).toHaveLength(0);
    });
  }
});

const BUILTIN_TEMPLATES = TEMPLATES.filter((t) => t.dir !== stressDir);
const STRESS_TEMPLATES = TEMPLATES.filter((t) => t.dir === stressDir);

function assertDiscoveredTemplates(
  discovered: readonly DiscoveredTemplate[],
  expected: readonly TemplateExpectation[],
): void {
  const byName = new Map(discovered.map((t) => [t.name, t]));
  for (const exp of expected) {
    const found = byName.get(exp.name);
    if (!found) {
      throw new Error(`Expected discovered template "${exp.name}".`);
    }
    expect(found.id).toBe(exp.id);
    expect(found.description).toBe(exp.description);
    expect(found.areaCount).toBe(exp.areaCount);
    expect(found.assetAssignmentCount).toBe(exp.assetAssignmentCount);
    expect(found.uniqueModelCount).toBeGreaterThan(0);
    expect(found.totalAssetCount).toBeGreaterThan(0);
  }
}

describe("Discovery integration", () => {
  test("discoverModels finds all shared built-in models", async () => {
    const models = await discoverModels(modelsDir);

    expect(models.length).toBe(MODELS.length);

    const discoveredNames = new Set(models.map((m) => m.name));
    for (const expected of MODELS) {
      expect(discoveredNames.has(expected.name)).toBe(true);
    }

    const discoveredByName = new Map(models.map((m) => [m.name, m]));
    for (const expected of MODELS) {
      const model = discoveredByName.get(expected.name);
      if (!model) {
        throw new Error(`Expected discovered model "${expected.name}".`);
      }
      if (typeof model.description !== "string") {
        throw new Error(`Expected discovered model "${expected.name}" to include a description.`);
      }
      expect(model.description.length).toBeGreaterThan(0);
      expect(model.methodCount).toBe(expected.methodCount);
      expect(model.lifecycleStageCount).toBe(expected.lifecycleStageCount);
    }
  });

  test("discoverTemplates finds all shipped templates", async () => {
    const templates = await discoverTemplates(templateBundlesDir);
    expect(templates.length).toBe(BUILTIN_TEMPLATES.length);
    assertDiscoveredTemplates(templates, BUILTIN_TEMPLATES);
  });

  test("discoverTemplates finds all 4 stress templates", async () => {
    const templates = await discoverTemplates(stressDir);
    expect(templates.length).toBe(STRESS_TEMPLATES.length);
    assertDiscoveredTemplates(templates, STRESS_TEMPLATES);
  });
});
