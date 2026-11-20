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
