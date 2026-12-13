import { expect, test } from "bun:test";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const ats = "switchgear-001";
const engines = ["generator-001", "generator-002", "generator-003"];

async function boot() {
  const stack = await bootTemplate(builtinTemplatePath("backup-power"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const bus = (member: string) => stack.read(ats, member);
  const set = (member: string, value: number | boolean) =>
    stack.runtime.setMemberValue(ats, member, value);
  stack.scheduler.tick();
  expect(stack.errors).toEqual([]);
  const run = (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      const measured = engines.reduce((total, id) => total + stack.read(id, "load_actual"), 0);
      stack.scheduler.tick();
      expect(bus("generation_kw")).toBeCloseTo(measured, 6);
      expect(bus("grid_closed") * bus("island_closed")).toBe(0);
      expect(bus("grid_kw") + bus("generation_kw") + bus("unserved_kw")).toBeCloseTo(
        bus("demand_kw"),
        5,
      );
      expect(bus("unserved_kw")).toBeGreaterThanOrEqual(0);
      if (bus("grid_closed"))
        for (const id of engines) expect(stack.read(id, "load_actual")).toBe(0);
    }
    for (const id of stack.graph.getNodes().keys())
      expect(stack.scheduler.isQuarantined(id)).toBe(false);
    expect(stack.errors).toEqual([]);
  };
  run(60);
  return { ...stack, bus, set, run };
}

test("ATS rides through a short dip without starting, then qualifies two sets before staged pickup", async () => {
  const { bus, set, run, read, runtime } = await boot();
  for (const [model, member, unit] of [
    ["automatic-switchgear", "grid_kw", "kW"],
    ["automatic-switchgear", "loss_s", "s"],
    ["diesel-generator", "frequency", "Hz"],
    ["diesel-generator", "voltage", "V"],
    ["diesel-generator", "fuel_rate", "L/h"],
    ["diesel-generator", "fuel_consumed_total", "L"],
    ["storage-tank", "transfer_lps", "L/s"],
    ["industrial-chiller", "cooling_load_kw", "kW"],
    ["centrifugal-pump", "flow_rate", "m3/h"],
    ["compressed-air-system", "header_pressure", "bar"],
    ["ac-induction-motor", "speed_feedback", "rpm"],
    ["ac-induction-motor", "power_draw", "kW"],
  ] as const)
    expect(runtime.getModel(model)?.members.find((m) => m.name === member)?.unit).toBe(unit);
  expect(bus("grid_kw")).toBeGreaterThan(1000);
  set("grid_available", false);
  run(1);
  expect(bus("unserved_kw")).toBe(bus("demand_kw"));
  set("grid_available", true);
  run(5);
  expect(bus("grid_closed")).toBe(1);
  expect(read("generator-001", "fuel_consumed_total")).toBe(0);
  set("grid_available", false);
  run(5);
  expect(read("generator-001", "voltage")).toBe(0);
  expect(read("air-receiver-001", "machine_demand_cfm")).toBeGreaterThan(0);
  run(3);
  expect(read("generator-001", "voltage")).toBeGreaterThan(380);
  expect(bus("generation_kw")).toBe(0);
  run(12);
  expect(bus("unserved_kw")).toBe(0);
  for (const id of engines.slice(0, 2)) {
    expect(Math.abs(read(id, "load_actual") - bus("demand_kw") / 2)).toBeLessThan(5);
    expect(Math.abs(read(id, "frequency") - 50)).toBeLessThan(0.5);
    expect(Math.abs(read(id, "voltage") - 400)).toBeLessThan(12);
  }
  expect(read("generator-003", "fuel_rate")).toBe(0);
  expect(read("generator-001", "load_actual")).toBe(read("generator-002", "load_actual"));
  expect(read("air-receiver-001", "machine_demand_cfm")).toBe(0);
  expect(read("motor-001", "speed_feedback")).toBeGreaterThan(1300);
});

test("hall fan starts unloaded, follows shaft speed across shift changes and coasts down", async () => {
  const { bus, graph, scheduler, set, run, read } = await boot();
  const speed = () => read("motor-001", "speed_feedback");
  const power = () => Number(graph.getNode("motor-001")?.previousProcessValues.get("power_draw"));
  expect(speed()).toBe(0);
  expect(power()).toBe(0);
  expect(read("motor-001", "energy_total")).toBe(0);
  scheduler.setTimeMultiplier(1000);
  for (let i = 0; i < 21; i++) scheduler.tick();
  scheduler.setTimeMultiplier(1);
  const shiftStart = 6 * 3600;
  run(shiftStart - bus("elapsed_s") - 40);
  set("grid_available", false);
  run(8);
  expect(speed()).toBe(200);
  expect(power()).toBeGreaterThan(0);
  expect(power()).toBeLessThan(0.2);
  run(22);
  expect(speed()).toBe(1450);
  const fullPower = power();
  expect(fullPower).toBeGreaterThan(7.5);
  expect(fullPower).toBeLessThan(8);
  run(20);
  expect(power()).toBeCloseTo(fullPower, 3);
  set("grid_available", true);
  run(95);
  expect(speed()).toBeGreaterThan(0);
  expect(speed()).toBeLessThan(1450);
  expect(power()).toBeLessThan(fullPower);
  run(5);
  expect(power()).toBe(0);
});

test("qualified sets take station service even with no critical demand", async () => {
  const { bus, set, run, runtime } = await boot();
  set("critical_load_kw", 0);
  run(100);
  set("grid_available", false);
  run(8);
  expect(bus("power_available")).toBe(0);
  run(22);
  expect(bus("online_count")).toBe(2);
  expect(bus("island_closed")).toBe(1);
  expect(bus("power_available")).toBe(1);
  expect(bus("station_backup_kw")).toBe(0);
  expect(bus("generation_kw")).toBeGreaterThan(0);
  set("critical_load_kw", 900);
  run(30);
  expect(bus("critical_served_kw")).toBe(900);
  set("critical_load_kw", 0);
  run(100);
  expect(bus("island_closed")).toBe(1);
  expect(bus("station_backup_kw")).toBe(0);
  for (const id of engines) runtime.triggerFault(id, "governor_fault");
  run(5);
  expect(bus("power_available")).toBe(0);
  runtime.clearFault("generator-001", "governor_fault");
  run(25);
  expect(bus("online_count")).toBe(1);
  expect(bus("island_closed")).toBe(1);
  expect(bus("generation_kw")).toBeGreaterThan(0);
});

test("low receiver pressure prevents black start until station service recharges the header", async () => {
  const { runtime, bus, run, read, set } = await boot();
  runtime.setMemberValue("compressor-001", "run_command", false);
  runtime.triggerFault("air-receiver-001", "header_leak");
  run(600);
  expect(read("air-receiver-001", "header_pressure")).toBeLessThan(7);
  set("grid_available", false);
  run(40);
  expect(bus("generation_kw")).toBe(0);
  expect(read("air-receiver-001", "machine_demand_cfm")).toBe(0);
  runtime.clearFault("air-receiver-001", "header_leak");
  runtime.setMemberValue("compressor-001", "run_command", true);
  run(5);
  expect(bus("station_backup_kw")).toBeGreaterThan(6);
  run(350);
  expect(bus("generation_kw")).toBeGreaterThan(1000);
  expect(bus("unserved_kw")).toBe(0);
  expect(bus("station_backup_kw")).toBe(0);
});

test("settled utility and island feeders meter the critical load and actual auxiliaries within one percent", async () => {
  const { graph, set, run, bus } = await boot();
  const process = (id: string, member: string) =>
    Number(graph.getNode(id)?.previousProcessValues.get(member));
  set("critical_load_kw", 1200);
  for (const grid of [true, false]) {
    set("grid_available", grid);
    run(50);
    let delivered = 0;
    let loads = 0;
    for (let second = 0; second < 120; second++) {
      run(1);
      delivered += bus(grid ? "grid_kw" : "generation_kw");
      const amps =
        process("pump-001", "motor_current") +
        process("pump-002", "motor_current") +
        process("compressor-001", "motor_current");
      loads +=
        1200 +
        process("chiller-001", "power_draw") +
        process("chiller-002", "power_draw") +
        process("motor-001", "power_draw") +
        Math.sqrt(3) * 0.4 * 0.85 * amps;
    }
    expect(Math.abs(delivered - loads) / loads).toBeLessThan(0.01);
  }
});

test("unstable grid resets return delay, retransfer breaks before make and hot sets survive a repeat loss", async () => {
  const { set, bus, run, read } = await boot();
  set("grid_available", false);
  run(45);
  set("grid_available", true);
  run(25);
  expect(bus("island_closed")).toBe(1);
  set("grid_available", false);
  run(1);
  set("grid_available", true);
  run(29);
  expect(bus("island_closed")).toBe(1);
  run(3);
  expect(bus("power_available")).toBe(0);
  expect(bus("served_kw")).toBe(0);
  run(1);
  expect(bus("grid_closed")).toBe(1);
  run(20);
  expect(read("generator-001", "fuel_rate")).toBeGreaterThan(15);
  expect(read("generator-001", "load_actual")).toBe(0);
  set("grid_available", false);
  run(7);
  expect(bus("unserved_kw")).toBe(0);
  expect(bus("generation_kw")).toBeGreaterThan(1000);
  set("grid_available", true);
  run(105);
  expect(read("generator-001", "fuel_rate")).toBe(0);
  expect(read("motor-001", "speed_feedback")).toBe(0);
});

test("reserve replaces a tripped duty set while the utility is still qualifying", async () => {
  const { runtime, bus, run, set, read } = await boot();
  set("grid_available", false);
  run(45);
  expect(bus("start_reserve")).toBe(0);
  set("grid_available", true);
  runtime.triggerFault("generator-001", "governor_fault");
  run(15);
  expect(bus("grid_closed")).toBe(0);
  expect(read("generator-003", "load_actual")).toBeGreaterThan(500);
  expect(bus("unserved_kw")).toBe(0);
});

test("standalone load bank applies each derate once even on short steps", async () => {
  const { runtime, scheduler, read } = await boot();
  const id = "standalone";
  runtime.spawn("diesel-generator", 1, { assetName: id });
  runtime.setMemberValue(id, "run_command", true);
  runtime.setMemberValue(id, "load_setpoint", 200);
  scheduler.setTimeMultiplier(0.1);
  for (let i = 0; i < 100; i++) scheduler.tick();
  expect(read(id, "load_actual")).toBe(200);
  for (const [fault, kw] of [
    ["fuel_filter_clogged", 170],
    ["coolant_leak", 180],
  ] as const) {
    runtime.triggerFault(id, fault);
    for (let i = 0; i < 30; i++) scheduler.tick();
    expect(read(id, "load_actual")).toBeCloseTo(kw, 5);
    runtime.clearFault(id, fault);
    for (let i = 0; i < 10; i++) scheduler.tick();
    expect(read(id, "load_actual")).toBe(200);
  }
});

for (const step of [0.5, 1, 2, 4]) {
  test(`at ${step} s steps, sets qualify after cranking and retransfer opens only after the last feeder sample`, async () => {
    const { graph, runtime, read } = await bootTemplate(builtinTemplatePath("backup-power"), {
      seed: 11,
      timeMultiplier: 1,
    });
    const scheduler = new Scheduler(
      { tickIntervalMs: 1000, timeMultiplier: step, maxStepS: step },
      runtime,
      graph,
      new LifecycleEngine(),
      new FaultEngine(),
      createEventBus(),
    );
    const bus = (member: string) => read(ats, member);
    scheduler.tick();
    runtime.setMemberValue(ats, "grid_available", false);
    for (let t = 0; t < 48; t += step) {
      scheduler.tick();
      const seconds = read("generator-001", "run_seconds");
      expect(read("generator-001", "ready")).toBe(seconds >= 7 ? 1 : 0);
    }
    expect(bus("generation_kw")).toBeGreaterThan(1000);
    runtime.setMemberValue(ats, "grid_available", true);
    let openSteps = 0;
    for (let t = 0; t < 48; t += step) {
      scheduler.tick();
      expect(bus("island_closed")).toBe(bus("generation_kw") > 0 ? 1 : 0);
      if (bus("grid_closed")) {
        expect(bus("island_closed")).toBe(0);
        expect(openSteps).toBe(1);
      } else if (!bus("island_closed")) {
        expect(bus("served_kw")).toBe(0);
        expect(bus("power_available")).toBe(0);
        openSteps++;
      }
    }
    expect(bus("grid_closed")).toBe(1);
  });
}

test("failed lead start calls reserve; another trip sheds excess until the duty unit recovers", async () => {
  const { runtime, bus, run, read, set } = await boot();
  runtime.triggerFault("generator-001", "starter_battery_weak");
  set("grid_available", false);
  run(16);
  expect(read("generator-001", "voltage")).toBe(0);
  expect(bus("generation_kw")).toBe(800);
  run(15);
  expect(read("generator-003", "load_actual")).toBeGreaterThan(500);
  expect(bus("unserved_kw")).toBe(0);
  runtime.triggerFault("generator-002", "governor_fault");
  run(6);
  expect(read("generator-002", "voltage")).toBe(0);
  expect(bus("unserved_kw")).toBeGreaterThan(200);
  expect(bus("generation_kw")).toBe(800);
  runtime.clearFault("generator-001", "starter_battery_weak");
  run(15);
  expect(bus("unserved_kw")).toBe(0);
  expect(read("generator-001", "load_actual")).toBeGreaterThan(500);
  runtime.clearFault("generator-002", "governor_fault");
  run(20);
  expect(read("generator-003", "load_actual")).toBe(0);
});

test("duty trip replaces an online set and the two feeder limit sheds overload", async () => {
  const { runtime, bus, set, run, read } = await boot();
  set("grid_available", false);
  run(40);
  runtime.triggerFault("generator-001", "coolant_leak");
  run(4);
  expect(bus("generation_kw")).toBe(800);
  run(14);
  expect(bus("unserved_kw")).toBe(0);
  expect(read("generator-003", "load_actual")).toBeGreaterThan(500);
  set("critical_load_kw", 1900);
  run(30);
  expect(bus("generation_kw")).toBe(1600);
  expect(bus("unserved_kw")).toBeGreaterThan(300);
  expect(bus("critical_served_kw")).toBeLessThan(1600);
  set("critical_load_kw", 900);
  run(45);
  expect(bus("critical_served_kw")).toBeCloseTo(900, 5);
  expect(bus("unserved_kw")).toBe(0);
  expect(read("chiller-001", "cooling_load_kw")).toBeCloseTo(90, 0);
  expect(read("generator-002", "fuel_rate")).toBeLessThan(130);
});

test("cooling follows actual service, requires circulation and changes duty on loss of either machine", async () => {
  const { runtime, bus, set, run, read } = await boot();
  expect(read("pump-001", "flow_rate")).toBeCloseTo(31.3, 0);
  expect(read("pump-002", "flow_rate")).toBe(0);
  expect(read("chiller-001", "cooling_load_kw")).toBeGreaterThan(100);
  expect(read("chiller-002", "cooling_load_kw")).toBe(0);
  set("grid_available", false);
  run(8);
  expect(read("chiller-001", "cooling_load_kw")).toBe(0);
  expect(bus("hall_heat_kw")).toBe(0);
  run(40);
  runtime.triggerFault("chiller-001", "compressor_failure");
  run(25);
  expect(read("chiller-002", "cooling_load_kw")).toBeGreaterThan(100);
  expect(read("chiller-001", "cooling_load_kw")).toBe(0);
  runtime.triggerFault("pump-001", "bearing_seizure");
  run(45);
  expect(read("pump-001", "flow_rate")).toBe(0);
  expect(read("pump-002", "flow_rate")).toBeCloseTo(31.3, 0);
  expect(bus("unmet_cooling_kw")).toBeLessThan(1);
  runtime.setMemberValue("pump-002", "run_command", false);
  run(15);
  expect(read("chiller-002", "cooling_load_kw")).toBe(0);
  expect(bus("unmet_cooling_kw")).toBeGreaterThan(100);
  runtime.clearFault("pump-001", "bearing_seizure");
  runtime.clearFault("chiller-001", "compressor_failure");
  run(30);
  expect(read("chiller-001", "supply_temp")).toBeGreaterThan(14);
  run(420);
  expect(read("chiller-001", "supply_temp")).toBeCloseTo(12, 0);
  expect(read("chiller-001", "cooling_load_kw")).toBeGreaterThan(100);
  expect(read("chiller-002", "cooling_load_kw")).toBe(0);
});
