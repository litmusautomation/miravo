import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import { AssetModelSchema } from "../../../packages/shared/src/index.ts";

async function hydraulics() {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  for (const model of ["centrifugal-pump", "storage-tank"]) {
    runtime.registerModel(
      await loadAssetModel(
        resolve(import.meta.dir, `../../../packages/content/models/${model}.asset.yaml`),
      ),
    );
  }
  return {
    runtime,
    run(seconds: number) {
      for (let i = 0; i < seconds; i++) scheduler.tick();
    },
    read(id: string, member: string) {
      const value = graph.getNode(id)?.previousProcessValues.get(member);
      if (typeof value !== "number") throw new Error(`Missing process value ${id}.${member}`);
      return value;
    },
  };
}

test("a regulated pump respects installed capacity and develops only its own differential pressure", async () => {
  const { runtime, run, read } = await hydraulics();
  for (const [id, demand] of [
    ["full", 150],
    ["half", 50],
    ["off", 0],
  ] as const) {
    runtime.spawn("centrifugal-pump", 1, {
      assetName: id,
      parameterOverrides: {
        flow_follow: 1,
        flow_setpoint_m3h: demand,
        rated_rpm: 3000,
        rated_flow: 100,
        rated_head: 60,
        suction_pressure_nominal: 4,
      },
    });
  }
  run(120);
  expect(read("full", "speed_feedback")).toBe(3000);
  expect(read("full", "flow_rate")).toBeCloseTo(100, 6);
  expect(read("full", "differential_head")).toBeCloseTo(60, 5);
  expect(read("full", "discharge_pressure")).toBeCloseTo(4 + 60 / 10.2, 5);
  expect(read("half", "differential_head")).toBeCloseTo(15, 5);
  expect(read("half", "flow_rate")).toBeCloseTo(50, 6);
  expect(read("off", "flow_rate")).toBe(0);
  expect(read("off", "discharge_pressure")).toBeCloseTo(4, 5);
  runtime.triggerFault("full", "cavitation");
  run(10);
  expect(read("full", "flow_rate")).toBeCloseTo(75, 6);
  expect(read("full", "discharge_pressure")).toBeCloseTo(4 + 48 / 10.2, 5);
});

test("gravity transfer debits only accepted water and stops at the source reserve", async () => {
  const { runtime, run, read } = await hydraulics();
  runtime.spawn("storage-tank", 1, {
    assetName: "raw",
    parameterOverrides: { metered: 1, nameplate_volume_l: 1000 },
    inputBindings: { draw_lps: { asset: "clear", member: "transfer_lps" } },
  });
  runtime.spawn("storage-tank", 1, {
    assetName: "clear",
    parameterOverrides: {
      metered: 1,
      nameplate_volume_l: 2000,
      inlet_control: 1,
      max_inflow_lps: 20,
    },
    inputBindings: { source_available_lps: { asset: "raw", member: "available_lps" } },
  });
  runtime.setMemberValue("raw", "fill_command", true);
  run(5);
  expect(read("clear", "transfer_lps")).toBeGreaterThan(9);
  runtime.triggerFault("clear", "inlet_valve_stuck");
  run(2);
  expect(read("clear", "transfer_lps")).toBeLessThan(2);
  expect(read("raw", "outflow_rate")).toBeCloseTo(read("clear", "transfer_lps"), 1);
  run(400);
  expect(read("clear", "inflow_rate")).toBeCloseTo(0, 6);
  expect(read("raw", "inventory_percent")).toBeCloseTo(5, 5);
  expect(read("clear", "inventory_percent")).toBeCloseTo(72.5, 5);
  runtime.triggerFault("clear", "outlet_leak");
  run(10);
  expect(read("clear", "inventory_percent")).toBeCloseTo(71.6, 5);
});

test("a metered day tank holds at idle, counts L/h once and refills from bulk to the high switch", async () => {
  const { runtime, run, read } = await hydraulics();
  runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "engine" },
      members: {
        burn: {
          kind: "variable",
          access: "readwrite",
          data_type: "Double",
          unit: "L/h",
          default: 0,
        },
      },
    }),
  );
  runtime.spawn("engine", 1, { assetName: "engine" });
  runtime.spawn("storage-tank", 1, {
    assetName: "bulk",
    parameterOverrides: { metered: 1, nameplate_volume_l: 1000 },
    inputBindings: { draw_lps: { asset: "day", member: "transfer_lps" } },
  });
  runtime.spawn("storage-tank", 1, {
    assetName: "day",
    parameterOverrides: {
      metered: 1,
      nameplate_volume_l: 100,
      inlet_control: 2,
      max_inflow_lps: 1,
      level_low_pct: 40,
      level_high_pct: 80,
    },
    inputBindings: {
      source_available_lps: { asset: "bulk", member: "available_lps" },
      draw_lph: { asset: "engine", member: "burn" },
    },
  });
  run(1900);
  expect(read("day", "inventory_percent")).toBe(50);
  runtime.setMemberValue("engine", "burn", 72);
  run(450);
  expect(read("day", "outflow_rate")).toBeCloseTo(0.02, 6);
  expect(read("day", "inventory_percent")).toBeCloseTo(41, 1);
  expect(read("day", "transfer_lps")).toBe(0);
  run(65);
  expect(read("day", "transfer_lps")).toBe(1);
  runtime.setMemberValue("engine", "burn", 0);
  run(60);
  const day = read("day", "inventory_percent");
  expect(day).toBeGreaterThanOrEqual(80);
  expect(day).toBeLessThan(81);
  expect(read("day", "transfer_lps")).toBe(0);
  expect(day + 10 * read("bulk", "inventory_percent")).toBeCloseTo(550 - 515 * 0.02, 5);
});

test("a full vessel spills excess pumped supply even with a biased level transmitter", async () => {
  const { runtime, run, read } = await hydraulics();
  runtime.spawn("centrifugal-pump", 1, {
    assetName: "feed",
    parameterOverrides: { flow_follow: 1, rated_flow: 36, flow_setpoint_m3h: 36 },
  });
  runtime.spawn("storage-tank", 1, {
    assetName: "vessel",
    parameterOverrides: { metered: 1, nameplate_volume_l: 1000 },
    inputBindings: { supply_a_m3h: { asset: "feed", member: "flow_rate" } },
  });
  run(10);
  runtime.triggerFault("vessel", "level_sensor_drift");
  run(1);
  expect(read("vessel", "level_percent") - read("vessel", "inventory_percent")).toBeCloseTo(4);
  const freeLitres = 10 * (100 - read("vessel", "inventory_percent"));
  let retained = 0;
  for (let i = 0; i < 60; i++) {
    retained += read("feed", "flow_rate") / 3.6;
    run(1);
    retained -= read("vessel", "spill_lps");
  }
  expect(read("vessel", "inventory_percent")).toBeCloseTo(100);
  expect(read("vessel", "spill_lps")).toBeCloseTo(10);
  expect(retained).toBeCloseTo(freeLitres, 6);
});

test("a pump slows on low stock without throttling its measured draw twice", async () => {
  const { runtime, run, read } = await hydraulics();
  runtime.spawn("storage-tank", 1, {
    assetName: "sump",
    parameterOverrides: { metered: 1, nameplate_volume_l: 1000, level_low_pct: 25 },
    inputBindings: { draw_a_m3h: { asset: "pump", member: "flow_rate" } },
  });
  runtime.spawn("centrifugal-pump", 1, {
    assetName: "pump",
    parameterOverrides: { flow_follow: 1, rated_flow: 36, flow_setpoint_m3h: 36 },
    inputBindings: { source_level_pct: { asset: "sump", member: "inventory_percent" } },
  });
  let delivered = 0;
  for (let i = 0; i < 120; i++) {
    run(1);
    delivered += read("pump", "flow_rate") / 3.6;
  }
  expect(read("pump", "flow_rate")).toBe(0);
  expect(delivered).toBeGreaterThan(445);
  expect(delivered).toBeLessThanOrEqual(450);
  expect(read("sump", "inventory_percent") * 10 + delivered).toBeCloseTo(500, 6);
});
