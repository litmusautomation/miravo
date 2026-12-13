import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const SEED = 42;
const TICK_MS = 1000;

interface SimStack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

interface LiveBootCase {
  readonly name: string;
  readonly path: string;
  readonly assertBootState: (graph: AssetGraph, assetId: string) => void;
}

function modelPath(name: string): string {
  return resolve(MODELS_DIR, `${name}.asset.yaml`);
}

async function createModelStack(path: string): Promise<SimStack> {
  const model = await loadAssetModel(path);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(SEED);
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn(model.model.name, 1);
  return { graph, runtime, scheduler };
}

function getAssetId(graph: AssetGraph): string {
  const [assetId] = graph.getNodes().keys();
  if (!assetId) throw new Error("No asset found");
  return assetId;
}

function getNumber(graph: AssetGraph, assetId: string, memberName: string): number {
  const value = graph.getNode(assetId)?.members.get(memberName)?.value;
  if (typeof value !== "number") {
    throw new Error(`Expected numeric "${memberName}" on "${assetId}", got ${String(value)}.`);
  }
  return value;
}

function getBoolean(graph: AssetGraph, assetId: string, memberName: string): boolean {
  const value = graph.getNode(assetId)?.members.get(memberName)?.value;
  if (typeof value !== "boolean") {
    throw new Error(`Expected Boolean "${memberName}" on "${assetId}", got ${String(value)}.`);
  }
  return value;
}

function getString(graph: AssetGraph, assetId: string, memberName: string): string {
  const value = graph.getNode(assetId)?.members.get(memberName)?.value;
  if (typeof value !== "string") {
    throw new Error(`Expected string "${memberName}" on "${assetId}", got ${String(value)}.`);
  }
  return value;
}

const LIVE_BOOT_CASES: readonly LiveBootCase[] = [
  {
    name: "ac-induction-motor",
    path: modelPath("ac-induction-motor"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "speed_feedback")).toBeGreaterThan(1500);
      expect(getNumber(graph, assetId, "power_draw")).toBeGreaterThan(3);
    },
  },
  {
    name: "air-compressor",
    path: modelPath("air-compressor"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "compressor_load_tag")).toBeGreaterThan(0.5);
      expect(getNumber(graph, assetId, "discharge_flow")).toBeGreaterThan(50);
    },
  },
  {
    name: "belt-conveyor",
    path: modelPath("belt-conveyor"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(graph.getNode(assetId)?.memberDefs.has("availability_state")).toBe(false);
      expect(getNumber(graph, assetId, "speed_feedback")).toBeGreaterThan(1);
      expect(getNumber(graph, assetId, "motor_current")).toBeGreaterThan(4);
    },
  },
  {
    name: "centrifugal-pump",
    path: modelPath("centrifugal-pump"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "speed_feedback")).toBeGreaterThan(1000);
      expect(getNumber(graph, assetId, "flow_rate")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "discharge_pressure")).toBeGreaterThan(3);
    },
  },
  {
    name: "hot-water-boiler",
    path: modelPath("hot-water-boiler"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "firing_rate")).toBeGreaterThan(40);
      expect(getNumber(graph, assetId, "supply_temperature")).toBeGreaterThan(50);
      expect(getBoolean(graph, assetId, "circulation_pump_running")).toBe(true);
    },
  },
  {
    name: "hvac-rtu",
    path: modelPath("hvac-rtu"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "supply_fan_speed")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "power_draw")).toBeGreaterThan(1);
    },
  },
  {
    name: "cleanroom-zone",
    path: modelPath("cleanroom-zone"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "fan_speed")).toBeGreaterThan(70);
      expect(getNumber(graph, assetId, "air_changes_per_hour")).toBeGreaterThan(15);
      expect(getNumber(graph, assetId, "differential_pressure")).toBeGreaterThan(10);
    },
  },
  {
    name: "heat-substation",
    path: modelPath("heat-substation"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "control_valve_position")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "primary_flow")).toBeGreaterThan(2);
      expect(getNumber(graph, assetId, "primary_supply_temp")).toBeGreaterThan(80);
    },
  },
  {
    name: "cooling-tower",
    path: modelPath("cooling-tower"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "condenser_water_flow")).toBeGreaterThan(60);
      expect(getNumber(graph, assetId, "heat_rejected_kw")).toBeGreaterThan(100);
      expect(getNumber(graph, assetId, "supply_temp")).toBeGreaterThan(25);
    },
  },
  {
    name: "cold-room",
    path: modelPath("cold-room"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "refrigeration_duty")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "available_capacity_kw")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "power_draw")).toBeGreaterThan(1);
    },
  },
  {
    name: "dry-room",
    path: modelPath("dry-room"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "fan_speed")).toBeGreaterThan(70);
      expect(getNumber(graph, assetId, "regen_air_temperature")).toBeGreaterThan(90);
      expect(getNumber(graph, assetId, "power_draw")).toBeGreaterThan(10);
    },
  },
  {
    name: "variable-frequency-drive",
    path: modelPath("variable-frequency-drive"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "output_frequency")).toBeGreaterThan(30);
      expect(getNumber(graph, assetId, "output_current")).toBeGreaterThan(5);
      expect(getNumber(graph, assetId, "dc_bus_voltage")).toBeGreaterThan(500);
    },
  },
  {
    name: "flow-control-valve",
    path: modelPath("flow-control-valve"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "flowing")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "travel_pct")).toBeGreaterThan(20);
      expect(getNumber(graph, assetId, "flow_rate")).toBeGreaterThan(5);
      expect(getNumber(graph, assetId, "differential_pressure_bar")).toBeGreaterThan(1);
    },
  },
  {
    name: "rotary-die-cutter",
    path: modelPath("rotary-die-cutter"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "web_speed")).toBeGreaterThan(49);
      expect(getNumber(graph, assetId, "cuts_per_min")).toBeGreaterThan(330);
      expect(getNumber(graph, assetId, "unwind_diameter_mm")).toBeGreaterThan(800);
    },
  },
  {
    name: "pouching-machine",
    path: modelPath("pouching-machine"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "pouches_per_min")).toBeGreaterThan(330);
      expect(getNumber(graph, assetId, "seal_jaw_1_temp")).toBeGreaterThan(175);
    },
  },
  {
    name: "cartoner",
    path: modelPath("cartoner"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "cartons_per_min")).toBeGreaterThan(27);
      expect(getNumber(graph, assetId, "carton_weight_g")).toBeGreaterThan(40);
    },
  },
  {
    name: "case-packer",
    path: modelPath("case-packer"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "cases_per_min")).toBeGreaterThan(2.7);
      expect(getNumber(graph, assetId, "air_supply_bar")).toBeGreaterThan(6);
    },
  },
  {
    name: "dispensing-booth",
    path: modelPath("dispensing-booth"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "downflow_velocity")).toBeGreaterThan(0.4);
    },
  },
  {
    name: "process-kettle",
    path: modelPath("process-kettle"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "agitator_speed")).toBeGreaterThan(70);
    },
  },
  {
    name: "vacuum-planetary-mixer",
    path: modelPath("vacuum-planetary-mixer"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "planetary_speed")).toBeGreaterThan(40);
    },
  },
  {
    name: "slot-die-coater",
    path: modelPath("slot-die-coater"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getNumber(graph, assetId, "line_speed")).toBeGreaterThan(19);
    },
  },
  {
    name: "curing-room",
    path: modelPath("curing-room"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "room_temperature")).toBeGreaterThan(29);
      expect(getNumber(graph, assetId, "heater_command_pct")).toBeGreaterThan(5);
      expect(getBoolean(graph, assetId, "circulation_fan_running")).toBe(true);
    },
  },
  {
    name: "purified-water-system",
    path: modelPath("purified-water-system"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(true);
      expect(getString(graph, assetId, "availability_state")).toBe("running");
      expect(getNumber(graph, assetId, "loop_velocity_ms")).toBeGreaterThan(1);
      expect(getNumber(graph, assetId, "conductivity_uscm")).toBeLessThan(1.3);
      expect(getNumber(graph, assetId, "toc_ppb")).toBeLessThan(500);
    },
  },
  {
    name: "utility-meter",
    path: modelPath("utility-meter"),
    assertBootState(graph, assetId) {
      expect(getNumber(graph, assetId, "power_kw")).toBeGreaterThan(10);
      expect(getNumber(graph, assetId, "power_factor")).toBeGreaterThan(0.8);
    },
  },
  {
    name: "weather-station",
    path: modelPath("weather-station"),
    assertBootState(graph, assetId) {
      expect(getNumber(graph, assetId, "barometric_pressure_mbar")).toBeGreaterThan(1000);
      expect(getNumber(graph, assetId, "wind_speed_ms")).toBeGreaterThan(0);
      expect(getNumber(graph, assetId, "relative_humidity")).toBeGreaterThan(20);
    },
  },
  {
    name: "dock-counter",
    path: modelPath("dock-counter"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "trailer_present")).toBe(true);
      expect(getBoolean(graph, assetId, "door_open")).toBe(true);
      expect(getBoolean(graph, assetId, "dock_light_on")).toBe(true);
    },
  },
  {
    name: "compressed-air-system",
    path: modelPath("compressed-air-system"),
    assertBootState(graph, assetId) {
      expect(getNumber(graph, assetId, "header_pressure")).toBeGreaterThan(8);
      expect(getNumber(graph, assetId, "header_pressure")).toBeLessThan(8.5);
      expect(getNumber(graph, assetId, "dew_point_degc")).toBeLessThan(5);
      expect(getString(graph, assetId, "health_state")).toBe("normal");
    },
  },
];

const STANDBY_BOOT_CASES: readonly LiveBootCase[] = [
  {
    name: "diesel-generator",
    path: modelPath("diesel-generator"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(false);
      expect(getString(graph, assetId, "health_state")).not.toBe("faulted");
      expect(getNumber(graph, assetId, "load_actual")).toBe(0);
      expect(getNumber(graph, assetId, "fuel_rate")).toBe(0);
    },
  },
  {
    name: "storage-tank",
    path: modelPath("storage-tank"),
    assertBootState(graph, assetId) {
      expect(getBoolean(graph, assetId, "running")).toBe(false);
      expect(getString(graph, assetId, "availability_state")).toBe("steady");
      expect(getNumber(graph, assetId, "inflow_rate")).toBe(0);
    },
  },
];

describe("Live Boot Contract", () => {
  for (const modelCase of LIVE_BOOT_CASES) {
    test(`${modelCase.name} boots healthy and operating`, async () => {
      const { graph, scheduler } = await createModelStack(modelCase.path);
      const assetId = getAssetId(graph);

      expect(getString(graph, assetId, "health_state")).not.toBe("faulted");
      expect(getBoolean(graph, assetId, "fault_active")).toBe(false);
      modelCase.assertBootState(graph, assetId);

      scheduler.stop();
    });
  }

  for (const modelCase of STANDBY_BOOT_CASES) {
    test(`${modelCase.name} stays healthy standby at boot`, async () => {
      const { graph, scheduler } = await createModelStack(modelCase.path);
      const assetId = getAssetId(graph);

      expect(getString(graph, assetId, "health_state")).not.toBe("faulted");
      expect(getBoolean(graph, assetId, "fault_active")).toBe(false);
      modelCase.assertBootState(graph, assetId);

      scheduler.stop();
    });
  }
});
