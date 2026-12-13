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
  tickIntervalMs = 1000,
) {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs, timeMultiplier: 1, maxStepS: tickIntervalMs / 1000 },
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
    parameter: (key: string, value: number) => {
      expect(runtime.setParameter("machine-001", key, value).success).toBe(true);
    },
    command: (running: boolean) => runtime.setMemberValue("machine-001", "run_command", running),
    tick: (steps = 1) => {
      for (let i = 0; i < steps; i++) scheduler.tick();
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

test("a new run clears the marker's last outcome after either a mark or a reject", async () => {
  const cell = await machine("inspection-marker", { accepted_serial: 0, rejected_parts: 0 });
  for (const signal of ["accepted_serial", "rejected_parts"]) {
    cell.set(signal, 1);
    cell.tick(3);
    expect(cell.read("last_result")).toBe(signal === "accepted_serial" ? 1 : 2);
    cell.set(signal, 0);
    cell.tick(3);
    expect(cell.read("marked_serial_seq")).toBe(0);
    expect(cell.read("last_result")).toBe(0);
  }
});

test("each accepted serial uses 0.6 kJ of marking energy at coarse and fine steps", async () => {
  for (const ms of [1000, 100, 250]) {
    const cell = await machine("inspection-marker", { accepted_serial: 0 }, {}, ms);
    cell.tick(4);
    const idle = Number(cell.read("power_draw"));
    for (const serial of [1, 4]) {
      cell.set("accepted_serial", serial);
      let energy = 0;
      for (let t = 0; t < 4000; t += ms) {
        cell.tick();
        energy += ((Number(cell.read("power_draw")) - idle) * ms) / 1000;
      }
      expect(energy).toBeCloseTo(0.6, 5);
    }
  }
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

test.each([
  [1000, 2.5],
  [250, 2.1],
  [4000, 2],
])("AMR cannot bank excess travel at %i ms steps and %f s per trip", async (ms, cycle) => {
  const amr = await machine(
    "industrial-robot",
    { packed_parts: 10 },
    { mobile: 1, nominal_cycle_s: cycle },
    ms,
  );
  amr.tick(15);
  expect(amr.read("running")).toBe(false);
  expect(amr.read("pick_count")).toBe(1);
  amr.parameter("nominal_cycle_s", 200);
  amr.set("packed_parts", 20);
  amr.tick(200000 / ms);
  expect(amr.read("pick_count")).toBe(1);
  amr.tick();
  expect(amr.read("pick_count")).toBe(2);
  amr.parameter("parts_per_tote", 30);
  amr.tick(3);
  expect(amr.read("pick_count")).toBe(2);
  expect(amr.read("running")).toBe(false);
});

test.each([
  [5, 0],
  [30, 0],
  [5, 1],
  [30, 1],
])(
  "a parked AMR needs %i new parts after a capacity edit (arm ticks: %i)",
  async (capacity, armTicks) => {
    const amr = await machine(
      "industrial-robot",
      { packed_parts: 20 },
      { mobile: 1, nominal_cycle_s: 2 },
    );
    amr.tick(6);
    expect(amr.read("pick_count")).toBe(2);
    if (armTicks) {
      amr.parameter("mobile", 0);
      amr.tick(armTicks);
      amr.parameter("mobile", 1);
    }
    amr.parameter("parts_per_tote", capacity);
    amr.tick(5);
    expect(amr.read("pick_count")).toBe(2);
    expect(amr.read("committed_parts")).toBe(20);
    expect(amr.read("running")).toBe(false);
    amr.set("packed_parts", 20 + capacity - 1);
    amr.tick(4);
    expect(amr.read("running")).toBe(false);
    amr.set("packed_parts", 20 + capacity);
    amr.tick(4);
    expect(amr.read("pick_count")).toBe(3);
    expect(amr.read("running")).toBe(false);
  },
);

test("arm motion pauses a loaded trip without reserving waiting parts", async () => {
  const robot = await machine(
    "industrial-robot",
    { packed_parts: 14 },
    { mobile: 1, nominal_cycle_s: 4 },
  );
  robot.tick(2);
  expect(robot.read("motion_cycles")).toBe(0.5);
  robot.parameter("mobile", 0);
  robot.parameter("parts_per_tote", 5);
  robot.set("packed_parts", 15);
  robot.tick(10);
  expect(robot.read("air_demand_cfm")).toBeGreaterThan(0);
  expect(robot.read("motion_cycles")).toBe(0.5);
  expect(robot.read("dispatched_totes")).toBe(1);
  expect(robot.read("committed_parts")).toBe(10);
  robot.parameter("mobile", 1);
  robot.tick(2);
  expect(robot.read("pick_count")).toBe(1);
  expect(robot.read("committed_parts")).toBe(10);
  robot.tick(5);
  expect(robot.read("pick_count")).toBe(2);
  expect(robot.read("committed_parts")).toBe(15);
  expect(robot.read("running")).toBe(false);
});

test("a packer reset during arm motion cancels the suspended load", async () => {
  const robot = await machine(
    "industrial-robot",
    { packed_parts: 20 },
    { mobile: 1, nominal_cycle_s: 4 },
  );
  robot.tick(6);
  expect(robot.read("motion_cycles")).toBe(1.5);
  robot.parameter("mobile", 0);
  robot.set("packed_parts", 0);
  robot.tick(5);
  expect(robot.read("motion_cycles")).toBe(0);
  expect(robot.read("committed_parts")).toBe(0);
  expect(robot.read("dispatched_totes")).toBe(0);
  robot.parameter("mobile", 1);
  robot.parameter("parts_per_tote", 5);
  robot.set("packed_parts", 5);
  robot.tick();
  expect(robot.read("packed_total")).toBe(0);
  robot.tick(3);
  expect(robot.read("motion_cycles")).toBe(0.75);
  expect(robot.read("pick_count")).toBe(0);
  robot.tick();
  expect(robot.read("pick_count")).toBe(1);
  expect(robot.read("committed_parts")).toBe(5);
});

test("capacity edits keep loads in transit and resize only the waiting backlog", async () => {
  const amr = await machine(
    "industrial-robot",
    { packed_parts: 59 },
    { mobile: 1, nominal_cycle_s: 3 },
    7000,
  );
  amr.tick();
  expect(amr.read("pick_count")).toBe(2);
  expect(amr.read("dispatched_totes")).toBe(3);
  expect(amr.read("committed_parts")).toBe(30);
  amr.parameter("parts_per_tote", 12);
  amr.tick();
  expect(amr.read("motion_cycles")).toBeCloseTo(14 / 3);
  expect(amr.read("committed_parts")).toBe(54);
  amr.parameter("parts_per_tote", 30);
  amr.tick(2);
  expect(amr.read("pick_count")).toBe(5);
  expect(amr.read("running")).toBe(false);
  amr.parameter("parts_per_tote", 5);
  amr.tick(2);
  expect(amr.read("pick_count")).toBe(6);
  expect(amr.read("committed_parts")).toBe(59);
  expect(amr.read("running")).toBe(false);
});

test("a long step carries travel into a waiting tote and leaves standalone patrols uncapped", async () => {
  const params = { mobile: 1, nominal_cycle_s: 3 };
  const amr = await machine("industrial-robot", { packed_parts: 20 }, params, 4000);
  amr.tick();
  expect(amr.read("pick_count")).toBe(1);
  expect(amr.read("motion_cycles")).toBeCloseTo(4 / 3);
  amr.tick();
  expect(amr.read("motion_cycles")).toBe(2);

  const patrol = await machine("industrial-robot", {}, params, 4000);
  patrol.tick(3);
  expect(patrol.read("pick_count")).toBe(4);
});

test("a new run discards delivered totes and partial trip time without resetting the battery", async () => {
  const amr = await machine(
    "industrial-robot",
    { packed_parts: 30 },
    { mobile: 1, parts_per_tote: 10, nominal_cycle_s: 20 },
  );
  amr.tick(51);
  expect(amr.read("pick_count")).toBe(2);
  expect(amr.read("running")).toBe(true);
  const soc = Number(amr.read("battery_soc_pct"));
  amr.set("packed_parts", 0);
  amr.tick(5);
  expect(amr.read("pick_count")).toBe(0);
  expect(amr.read("running")).toBe(false);
  expect(amr.read("battery_soc_pct")).toBeLessThanOrEqual(soc);
  expect(amr.read("dispatched_totes")).toBe(0);
  expect(amr.read("committed_parts")).toBe(0);
  amr.set("packed_parts", 10);
  amr.tick(16);
  expect(amr.read("running")).toBe(true);
  expect(amr.read("pick_count")).toBe(0);
  amr.tick(8);
  expect(amr.read("pick_count")).toBe(1);
  expect(amr.read("running")).toBe(false);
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

test("a hot sump keeps requesting cooling while stopped and trips only on restart", async () => {
  const cnc = await machine("cnc-spindle", { cycle_progress: 0.2, cooling_flow_m3h: 0 }, {}, 100);
  for (let i = 0; i < 6000; i++) {
    cnc.tick();
    if (Number(cnc.read("sump_temp")) >= 36.99) break;
  }
  expect(cnc.read("sump_temp")).toBeLessThan(37);
  cnc.command(false);
  cnc.tick(10);
  expect(cnc.read("spindle_speed_reference")).toBe(0);
  expect(cnc.faults?.has("coolant_overtemp")).toBe(false);
  expect(cnc.read("cooling_demand_kw")).toBeGreaterThan(9);
  cnc.tick(60);
  expect(cnc.read("running")).toBe(false);
  expect(cnc.read("sump_temp")).toBeGreaterThan(37);
  expect(cnc.faults?.has("coolant_overtemp")).toBe(false);
  cnc.command(true);
  cnc.tick(5);
  expect(cnc.faults?.has("coolant_overtemp")).toBe(true);
});

test("a paused bound press retains the workpiece without moving or refilling the clamp", async () => {
  const press = await machine("hydraulic-press", { cycle_progress: 0.75, cycle_length_s: 35 });
  press.tick(5);
  for (const running of [true, false, true]) {
    press.command(running);
    press.tick(20);
    expect(press.read("press_phase")).toBe(4);
    expect(press.read("clamp_active")).toBe(true);
    expect(press.read("clamp_pressure")).toBeGreaterThan(4);
    expect(press.read("ram_position")).toBeGreaterThan(275);
    expect(press.read("ram_speed")).toBe(0);
    expect(press.read("air_demand_cfm")).toBe(0);
  }
  press.set("cycle_progress", 0.5);
  press.tick(3);
  expect(press.read("ram_speed")).toBeGreaterThan(0);
  press.command(false);
  press.tick(5);
  expect(press.read("ram_position")).toBeGreaterThan(250);
  expect(press.read("ram_speed")).toBe(0);
  press.set("cycle_progress", 0);
  press.tick(3);
  expect(press.read("ram_position")).toBe(0);
  expect(press.read("clamp_active")).toBe(false);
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
