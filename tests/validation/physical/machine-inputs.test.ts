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

async function machine(
  name: string,
  inputs: Record<string, number>,
  parameterOverrides: Record<string, number> = {},
) {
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
  runtime.registerModel(
    await loadAssetModel(
      resolve(import.meta.dir, `../../../packages/content/models/${name}.asset.yaml`),
    ),
  );
  runtime.registerModel({
    schema_version: "2",
    model: { name: "signals" },
    members: Object.fromEntries(
      Object.entries(inputs).map(([key, value]) => [
        key,
        { kind: "variable", access: "readwrite", data_type: "Double", default: value },
      ]),
    ),
  });
  runtime.spawn("signals", 1, { assetName: "signals-001" });
  runtime.spawn(name, 1, {
    assetName: "machine-001",
    parameterOverrides,
    inputBindings: Object.fromEntries(
      Object.keys(inputs).map((member) => [member, { asset: "signals-001", member }]),
    ),
  });
  const node = graph.getNode("machine-001");
  return {
    set: (key: string, value: number) => runtime.setMemberValue("signals-001", key, value),
    tick: (seconds = 1) => {
      for (let i = 0; i < seconds; i++) scheduler.tick();
    },
    read: (key: string) => node?.members.get(key)?.value,
    faults: node?.activeFaults,
  };
}

test("inspection rejects do not fire the marker or replace the last successful serial", async () => {
  const cell = await machine("inspection-marker", {
    cycle_progress: 0.4,
    accepted_serial: 0,
    rejected_parts: 0,
  });
  cell.tick(3);
  expect(cell.read("inspecting")).toBe(true);
  cell.set("accepted_serial", 44);
  cell.set("cycle_progress", 0);
  function pulse() {
    cell.tick();
    return cell.read("mark_pulse");
  }
  expect([pulse(), pulse(), pulse()]).toEqual([false, true, false]);
  expect(cell.read("last_result")).toBe(1);
  cell.set("rejected_parts", 1);
  expect([pulse(), pulse(), pulse()]).toEqual([false, false, false]);
  expect(cell.read("last_result")).toBe(2);
  expect(cell.read("marked_serial_seq")).toBe(44);
});

test("arm counts handed-off pieces, not motion, and draws air only during work", async () => {
  const arm = await machine("industrial-robot", { completed_parts: 3, cycle_length_s: 17 });
  arm.tick(40);
  expect(arm.read("cycle_time")).toBe(17);
  expect(arm.read("pick_count")).toBe(3);
  expect(arm.read("air_demand_cfm")).toBeGreaterThan(2);
  arm.set("completed_parts", 4);
  arm.set("cycle_length_s", 0);
  arm.tick(3);
  expect(arm.read("pick_count")).toBe(4);
  expect(arm.read("air_demand_cfm")).toBe(0);
});

test("AMR waits for full totes, delivers the backlog and parks", async () => {
  const amr = await machine(
    "industrial-robot",
    { packed_parts: 9 },
    { mobile: 1, parts_per_tote: 10, nominal_cycle_s: 20 },
  );
  amr.tick(100);
  expect(amr.read("power_draw")).toBe(0);
  expect(amr.read("pick_count")).toBe(0);
  amr.set("packed_parts", 21);
  amr.tick(15);
  expect(amr.read("pick_count")).toBe(0);
  expect(amr.read("running")).toBe(true);
  expect(amr.read("air_demand_cfm")).toBe(0);
  amr.tick(60);
  expect(amr.read("pick_count")).toBe(2);
  expect(amr.read("running")).toBe(false);
  expect(amr.read("power_draw")).toBe(0);
});

test("CNC recipes cut then finish; a failed pump trips on retained heat and recovers", async () => {
  const cnc = await machine("cnc-spindle", {
    cycle_progress: 0.2,
    product_id: 1,
    cooling_flow_m3h: 5,
    cooling_supply_temp_c: 18,
    cooling_service_pu: 1,
  });
  cnc.tick(90);
  expect(cnc.read("spindle_speed_setpoint")).toBe(8000);
  expect(cnc.read("spindle_load")).toBeGreaterThan(50);
  expect(cnc.read("cooling_demand_kw")).toBeGreaterThan(5);
  cnc.set("cycle_progress", 0.8);
  cnc.tick(5);
  expect(cnc.read("spindle_speed_setpoint")).toBe(10500);
  expect(cnc.read("spindle_load")).toBeLessThan(30);
  cnc.set("product_id", 2);
  cnc.set("cycle_progress", 0.1);
  cnc.tick(5);
  expect(cnc.read("spindle_speed_setpoint")).toBe(7500);
  cnc.set("cooling_supply_temp_c", 35);
  cnc.tick(4);
  expect(cnc.read("cooling_delivered_kw")).toBe(0);
  cnc.set("cooling_supply_temp_c", 18);
  cnc.set("cooling_service_pu", 0.5);
  cnc.tick(5);
  expect(cnc.read("cooling_delivered_kw")).toBeCloseTo(Number(cnc.read("cooling_demand_kw")) / 2);
  cnc.set("cooling_service_pu", 1);
  cnc.set("cooling_flow_m3h", 0);
  cnc.tick(10);
  expect(cnc.read("coolant_temp")).toBeLessThan(30);
  cnc.tick(600);
  expect(cnc.faults?.has("coolant_overtemp")).toBe(true);
  expect(cnc.read("cooling_demand_kw")).toBeGreaterThan(2);
  cnc.set("cooling_flow_m3h", 5);
  cnc.tick(300);
  expect(cnc.faults?.has("coolant_overtemp")).toBe(false);
  expect(cnc.read("coolant_temp")).toBeLessThan(30);
});

test("a 35 s press cycle has one clamped stroke, followed by release", async () => {
  const press = await machine("hydraulic-press", { cycle_progress: 0, cycle_length_s: 35 });
  const phases = new Set();
  let strokes = 0;
  let previous = 0;
  for (let i = 0; i < 35; i++) {
    press.set("cycle_progress", i / 35);
    press.tick();
    const phase = press.read("press_phase");
    phases.add(phase);
    if (phase === 3 && previous !== 3) strokes++;
    if (phase === 3) expect(press.read("ram_speed")).toBeCloseTo(3.06, 1);
    if (phase === 4) {
      expect(press.read("ram_speed")).toBe(0);
      expect(press.read("clamp_active")).toBe(true);
      expect(press.read("press_force")).toBeGreaterThan(100);
      expect(press.read("ram_position")).toBeGreaterThan(270);
    }
    if (phase === 1) expect(press.read("air_demand_cfm")).toBeGreaterThan(0);
    previous = Number(phase);
  }
  expect([...phases]).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(strokes).toBe(1);
  press.set("cycle_progress", 1);
  press.tick(5);
  expect(press.read("air_demand_cfm")).toBe(0);
  expect(press.read("press_phase")).toBe(0);
});
