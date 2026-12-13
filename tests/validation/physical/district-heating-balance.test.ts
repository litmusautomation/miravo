import { describe, expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const SUBS = [
  "sub-hospital-001",
  "sub-university-001",
  "sub-residential-001",
  "sub-office-001",
] as const;
const BOILERS = ["boiler-001", "boiler-002", "boiler-003"] as const;
const ACCUMULATOR = "accumulator-001";

async function boot(seed = 11, timeMultiplier = 1) {
  const stack = await bootTemplate(builtinTemplatePath("district-heating"), {
    seed,
    timeMultiplier,
  });
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += timeMultiplier) stack.scheduler.tick();
  };
  const sum = (ids: readonly string[], member: string) =>
    ids.reduce((total, id) => total + stack.read(id, member), 0);
  const store = (member: string) => stack.read(ACCUMULATOR, member);
  return { ...stack, run, sum, store };
}

describe("District heating: pump transfer, blackout and recovery", () => {
  for (const circuit of ["network", "primary"]) {
    test(`${circuit} standby carries duty; losing both pumps cuts off heat on that circuit`, async () => {
      const { runtime, run, read, sum, store, errors } = await boot();
      const duty = `${circuit}-pump-001`;
      const standby = `${circuit}-pump-002`;
      run(1200);
      const before = read(duty, "flow_rate");
      expect(before).toBeGreaterThan(20);
      expect(read(duty, "speed_feedback")).toBeGreaterThan(300);
      expect(read(standby, "speed_feedback")).toBe(0);
      expect(read(standby, "flow_rate")).toBe(0);
      runtime.triggerFault(duty, "bearing_seizure");
      run(120);
      expect(read(duty, "speed_feedback")).toBeLessThan(50);
      expect(read(standby, "speed_feedback")).toBeGreaterThan(300);
      expect(Math.abs(read(standby, "flow_rate") - before)).toBeLessThan(10);
      const hot = store("liquid_temperature");
      runtime.triggerFault(standby, "bearing_seizure");
      run(120);
      for (const id of SUBS) expect(read(id, "heat_demand_kw")).toBeGreaterThan(300);
      if (circuit === "network") {
        expect(store("outflow_rate")).toBe(0);
        expect(sum(SUBS, "primary_flow")).toBe(0);
        expect(sum(SUBS, "heat_delivered_kw")).toBe(0);
        expect(store("distribution_loss_kw")).toBeWithin(100, 250);
        expect(store("network_draw_kw")).toBeCloseTo(0, 6);
      } else {
        expect(store("inflow_rate")).toBe(0);
        expect(sum(SUBS, "heat_delivered_kw")).toBeGreaterThan(3000);
        expect(store("liquid_temperature")).toBeLessThan(hot - 0.8);
      }
      expect(sum(BOILERS, "heat_delivered_kw")).toBe(0);
      for (const id of [duty, standby]) runtime.clearFault(id, "bearing_seizure");
      run(300);
      expect(read(duty, "flow_rate")).toBeGreaterThan(20);
      expect(read(standby, "speed_feedback")).toBe(0);
      expect(sum(BOILERS, "heat_delivered_kw")).toBeGreaterThan(3000);
      expect(sum(SUBS, "heat_delivered_kw")).toBeGreaterThan(3000);
      expect(errors).toEqual([]);
    });
  }
});

test("stagnant mains lose stored heat and cannot deliver a restarted plant's hot water", async () => {
  const { runtime, run, read, sum, store, errors } = await boot(20261004, 10);
  run(1800);
  for (const id of BOILERS) expect(invokeMethod(id, "Stop", {}, runtime).success).toBe(true);
  run(7200);
  const pumps = ["network-pump-001", "network-pump-002"];
  for (const pump of pumps) runtime.triggerFault(pump, "bearing_seizure");
  run(120);
  const cold = read(SUBS[3], "primary_supply_temp");
  for (const id of BOILERS) expect(invokeMethod(id, "Start", {}, runtime).success).toBe(true);
  run(3600);
  expect(store("liquid_temperature")).toBeGreaterThan(cold + 10);
  expect(sum(SUBS, "primary_flow")).toBe(0);
  expect(read(SUBS[3], "primary_supply_temp")).toBeLessThan(cold - 1);
  expect(sum(SUBS, "pipe_charge_kw")).toBeCloseTo(-store("distribution_loss_kw"), 1);
  const meter = read(SUBS[3], "heat_energy_total");
  for (const pump of pumps) runtime.clearFault(pump, "bearing_seizure");
  run(300);
  expect(read(SUBS[3], "primary_flow")).toBeGreaterThan(1);
  expect(read(SUBS[3], "heat_energy_total") - meter).toBeLessThan(1);
  run(5400);
  expect(read(SUBS[3], "heat_delivered_kw")).toBeGreaterThan(300);
  expect(errors).toEqual([]);
}, 20000);

test("an isolated plant recharges at low fire then coasts without burning gas", async () => {
  const { runtime, run, read, store, graph, errors } = await boot();
  run(1800);
  for (const id of BOILERS) expect(invokeMethod(id, "Stop", {}, runtime).success).toBe(true);
  run(110);
  for (const id of ["network-pump-001", "network-pump-002"])
    runtime.triggerFault(id, "bearing_seizure");
  run(60);
  const cold = store("liquid_temperature");
  const lead = BOILERS[0];
  expect(invokeMethod(lead, "Start", {}, runtime).success).toBe(true);
  const gas = read(lead, "fuel_consumed_total");
  let fired = 0;
  let lowFire = 0;
  let coast = 0;
  for (let i = 0; i < 3600; i++) {
    const before = read(lead, "fuel_consumed_total");
    run(1);
    const rate = read(lead, "firing_rate");
    expect(graph.getNode(lead)?.members.get("running")?.value).toBe(rate > 0);
    if (rate > 0) {
      expect(rate).toBeGreaterThanOrEqual(10);
      if (rate === 10) lowFire++;
    } else if (lowFire) {
      expect(read(lead, "heat_delivered_kw")).toBe(0);
      expect(read(lead, "fuel_consumed_total")).toBe(before);
      coast++;
    }
    fired += read(lead, "heat_delivered_kw") / 3600;
  }
  expect(lowFire).toBeGreaterThan(300);
  expect(coast).toBeGreaterThan(300);
  expect(store("liquid_temperature")).toBeWithin(cold + 0.8, 90.1);
  expect(((read(lead, "fuel_consumed_total") - gas) * 9.2) / fired).toBeWithin(0.99, 1.01);
  expect(errors).toEqual([]);
});

test("gas, boiler output, network extraction, customer meters and storage close through a trip", async () => {
  const { runtime, graph, run, read, store, sum, errors } = await boot();
  run(1800);
  for (const [id, tag, unit] of [
    [ACCUMULATOR, "inflow_rate", "L/s"],
    [ACCUMULATOR, "liquid_temperature", "degC"],
    [ACCUMULATOR, "distribution_loss_kw", "kW"],
    [BOILERS[0], "primary_flow_lpm", "L/min"],
    [BOILERS[0], "firing_rate", "%"],
    [BOILERS[0], "fuel_consumed_total", "m3"],
    [SUBS[0], "primary_flow", "m3/h"],
    [SUBS[0], "cell_turnover", "Hz"],
    [SUBS[0], "network_return_temp", "degC"],
    [SUBS[0], "pipe_charge_kw", "kW"],
    [SUBS[0], "heat_energy_total", "kWh"],
  ] as const)
    expect(graph.getNode(id)?.memberDefs.get(tag)?.unit, tag).toBe(unit);
  const start = store("liquid_temperature");
  const gas = sum(BOILERS, "fuel_consumed_total");
  const meter = sum(SUBS, "heat_energy_total");
  let fired = 0;
  let delivered = 0;
  let loss = 0;
  let pipes = 0;
  let trunk = 0;
  let branches = 0;
  let primary = 0;
  let boilerFlow = 0;
  let extraction = 0;
  let standing = 0;
  for (let t = 0; t < 1800; t++) {
    if (t === 300 || t === 900) {
      for (const id of BOILERS)
        expect(invokeMethod(id, t === 300 ? "Stop" : "Start", {}, runtime).success).toBe(true);
    }
    run(1);
    expect(store("level_percent")).toBe(100);
    expect(store("liquid_temperature")).toBeWithin(80, 91);
    expect(store("standing_loss_kw")).toBeWithin(4, 6);
    expect(store("distribution_loss_kw")).toBeWithin(80, 250);
    trunk += read("network-pump-001", "flow_rate");
    branches += sum(SUBS, "primary_flow") + store("trunk_bypass_m3h");
    primary += read("primary-pump-001", "flow_rate");
    boilerFlow += sum(BOILERS, "primary_flow_lpm") * 0.06;
    fired += sum(BOILERS, "heat_delivered_kw");
    delivered += sum(SUBS, "heat_delivered_kw");
    standing += store("standing_loss_kw");
    loss += store("distribution_loss_kw");
    pipes += sum(SUBS, "pipe_charge_kw");
    for (const id of SUBS) {
      const flow = read(id, "primary_flow");
      const supply = read(id, "primary_supply_temp");
      const ret = read(id, "primary_return_temp");
      expect(flow).toBeWithin(1, 60);
      expect(ret).toBeWithin(25, supply);
      expect(read(id, "heat_delivered_kw")).toBeCloseTo(1.163 * flow * (supply - ret), 6);
      extraction +=
        1.163 * flow * (read(id, "plant_supply_temp") - read(id, "network_return_temp"));
    }
    if (t === 899) {
      expect(store("liquid_temperature")).toBeLessThan(start - 4);
      expect(pipes / 3600).toBeLessThan(-10);
    }
  }
  const stored = (store("liquid_temperature") - start) * 116.3;
  const billed = sum(SUBS, "heat_energy_total") - meter;
  const useful = fired / 3600;
  expect(boilerFlow / primary).toBeWithin(0.99, 1.01);
  expect(branches / trunk).toBeWithin(0.99, 1.01);
  expect(((sum(BOILERS, "fuel_consumed_total") - gas) * 9.2) / useful).toBeWithin(0.99, 1.01);
  expect((billed * 3600) / delivered).toBeWithin(0.99, 1.01);
  expect((billed + (standing + loss + pipes) / 3600 + stored) / useful).toBeWithin(0.99, 1.01);
  expect(((extraction + standing) / 3600 + stored) / useful).toBeWithin(0.99, 1.01);
  expect(errors).toEqual([]);
});

test("stopping customers passes already dispatched water without extracting heat", async () => {
  const { runtime, scheduler, run, read, sum, store, errors } = await boot(11, 60);
  run(1200);
  scheduler.setTimeMultiplier(1);
  expect(sum(SUBS, "heat_delivered_kw")).toBeGreaterThan(3000);
  for (const id of SUBS) expect(invokeMethod(id, "Stop", {}, runtime).success).toBe(true);
  for (let i = 0; i < 6; i++) {
    const allocated = store("outflow_rate") * 3.6 - store("trunk_bypass_m3h");
    if (i < 2) expect(allocated).toBeGreaterThan(20);
    else expect(allocated).toBeCloseTo(0);
    scheduler.tick();
    expect(sum(SUBS, "primary_flow")).toBeCloseTo(allocated, 6);
    expect(sum(SUBS, "heat_delivered_kw")).toBe(0);
    for (const id of SUBS) {
      if (read(id, "primary_flow") > 0)
        expect(read(id, "primary_return_temp")).toBeCloseTo(read(id, "primary_supply_temp"), 6);
    }
  }
  expect(errors).toEqual([]);
});

test("customer isolation unloads the boilers; lag stages pick up a failed lead", async () => {
  const { runtime, run, read, sum, store, errors } = await boot();
  run(2400);
  expect(sum(BOILERS, "heat_delivered_kw")).toBeGreaterThan(3500);
  expect(read(BOILERS[2], "heat_delivered_kw")).toBeGreaterThan(200);
  for (const id of SUBS.slice(0, 3))
    expect(invokeMethod(id, "Stop", {}, runtime).success).toBe(true);
  run(600);
  const load = sum(SUBS, "heat_delivered_kw");
  expect(load).toBeWithin(300, 600);
  expect(store("trunk_bypass_m3h")).toBeGreaterThan(4);
  expect(store("outflow_rate") * 3.6 - store("trunk_bypass_m3h")).toBeCloseTo(
    read(SUBS[3], "primary_flow"),
    1,
  );
  expect(sum(BOILERS, "heat_delivered_kw")).toBeWithin(load, load + 50);
  expect(read(BOILERS[0], "firing_rate")).toBeWithin(5, 25);
  expect(read(BOILERS[2], "heat_delivered_kw")).toBe(0);
  runtime.triggerFault(BOILERS[0], "circulation_pump_failure");
  run(60);
  expect(read(BOILERS[0], "heat_delivered_kw")).toBe(0);
  expect(sum(BOILERS.slice(1), "heat_delivered_kw")).toBeGreaterThan(load);
  expect(store("liquid_temperature")).toBeCloseTo(90, 1);
  run(180);
  expect(read(BOILERS[0], "heat_delivered_kw")).toBeGreaterThan(100);
  expect(read(BOILERS[2], "heat_delivered_kw")).toBe(0);
  for (const id of SUBS.slice(0, 3))
    expect(invokeMethod(id, "Start", {}, runtime).success).toBe(true);
  run(600);
  expect(sum(BOILERS, "heat_delivered_kw")).toBeGreaterThan(3500);
  expect(errors).toEqual([]);
});

test("valve restriction cuts heat; low delta-T raises flow and mixes into the boiler return", async () => {
  const { runtime, run, read, sum, store, errors } = await boot();
  const id = SUBS[1];
  run(3600);
  const initial = read(id, "heat_delivered_kw");
  const normal = read(id, "primary_flow");
  runtime.triggerFault(id, "valve_stuck");
  run(120);
  expect(read(id, "control_valve_position")).toBeCloseTo(40, 0);
  expect(read(id, "heat_delivered_kw")).toBeLessThan(initial * 0.85);
  expect(read(id, "primary_flow")).toBeLessThan(normal * 0.85);
  runtime.clearFault(id, "valve_stuck");
  run(300);
  expect(read(id, "heat_delivered_kw")).toBeGreaterThan(initial * 0.95);
  const mixed = store("network_return_temp");
  runtime.triggerFault(id, "low_delta_t");
  run(120);
  expect(read(id, "primary_return_temp")).toBeGreaterThan(mixed + 12);
  expect(store("network_return_temp")).toBeLessThan(mixed + 1);
  run(780);
  expect(read(id, "primary_flow")).toBeGreaterThan(normal * 1.25);
  const weighted =
    SUBS.reduce(
      (total, sub) => total + read(sub, "primary_flow") * read(sub, "network_return_temp"),
      0,
    ) / sum(SUBS, "primary_flow");
  expect(weighted).toBeGreaterThan(mixed + 5);
  expect(weighted).toBeLessThan(read(id, "primary_return_temp") - 5);
  expect(store("network_return_temp")).toBeCloseTo(weighted, 1);
  const coldFraction = sum(SUBS, "primary_flow") / (store("inflow_rate") * 3.6);
  const inlet = coldFraction * weighted + (1 - coldFraction) * store("liquid_temperature");
  expect(store("boiler_return_temp")).toBeCloseTo(inlet, 1);
  for (const boiler of BOILERS)
    expect(Math.abs(read(boiler, "return_temperature") - inlet)).toBeLessThan(1);
  runtime.clearFault(id, "low_delta_t");
  run(1200);
  expect(store("network_return_temp")).toBeLessThan(weighted - 5);
  expect(errors).toEqual([]);
});

test("every substation follows the hospital's outdoor temperature", async () => {
  const { run, read, errors } = await boot(5, 10);
  run(1800);
  for (let t = 0; t < 6 * 3600; t += 600) {
    run(600);
    const city = read(SUBS[0], "outdoor_temperature");
    for (const id of SUBS.slice(1))
      expect(Math.abs(read(id, "outdoor_temperature") - city), id).toBeLessThan(1.5);
  }
  expect(errors).toEqual([]);
}, 20000);
