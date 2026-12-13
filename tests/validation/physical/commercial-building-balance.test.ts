import { expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const floors = ["rtu-001", "rtu-002", "rtu-003"];

async function boot() {
  const stack = await bootTemplate(builtinTemplatePath("commercial-building"), {
    seed: 11,
    timeMultiplier: 1,
  });
  const run = (ticks: number) => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
    expect(stack.errors).toEqual([]);
  };
  const command = (asset: string, method: string, args: Record<string, boolean> = {}) => {
    expect(invokeMethod(asset, method, args, stack.runtime).success).toBe(true);
  };
  const process = (asset: string, member: string) => {
    const value = stack.graph.getNode(asset)?.previousProcessValues.get(member);
    if (typeof value !== "number") throw new Error(`Missing numeric ${asset}.${member}`);
    return value;
  };
  const sum = (member: string) => floors.reduce((total, id) => total + process(id, member), 0);
  const checkMeters = () => {
    const { read } = stack;
    const meters = ["floor-1-meter", "floor-2-meter", "floor-3-meter", "plant-meter"];
    const loads = floors.map(
      (id, i) => process(id, "power_draw") + process("bms-001", `floor_${i + 1}_load_kw`),
    );
    const amps = process("pump-001", "motor_current") + process("pump-002", "motor_current");
    loads.push(
      process("chiller-001", "power_draw") +
        process("motor-001", "power_draw") +
        process("motor-002", "power_draw") +
        (Math.sqrt(3) * 400 * 0.9 * amps) / 1000,
    );
    const gas = process("boiler-001", "fuel_flow");
    run(1);
    for (const [i, id] of meters.entries()) balanced(process(id, "power_kw"), loads[i]);
    if (gas > 0) balanced(read("gas-main", "flow_m3h"), gas);
    else expect(read("gas-main", "flow_m3h")).toBe(0);
    const total = (member: string) => meters.reduce((acc, id) => acc + read(id, member), 0);
    const power = total("power_kw");
    const energy = total("energy_kwh");
    run(1);
    balanced(read("electric-main", "power_kw"), power);
    balanced(read("electric-main", "energy_kwh"), energy);
  };
  return { ...stack, run, command, process, sum, checkMeters };
}

test("overnight setback gives way to occupied lighting and ventilation even if a rooftop stops", async () => {
  const { run, read, runtime, command } = await boot();
  run(60);
  expect(read(floors[0], "internal_heat_gain")).toBeCloseTo(2);
  const vacant = read("floor-1-meter", "power_kw");
  const fans = ["motor-001", "motor-002"];
  const idlePower = fans.map((id) => read(id, "power_draw"));
  runtime.setMemberValue("bms-001", "occupancy_override", 1);
  run(5);
  expect(read("floor-1-meter", "power_kw")).toBeGreaterThan(vacant + 7);
  run(30);
  for (const [i, id] of fans.entries()) {
    expect(read(id, "speed_feedback")).toBeGreaterThan(800);
    expect(read(id, "power_draw")).toBeGreaterThan(idlePower[i] + 0.5);
  }
  command(floors[0], "Stop");
  run(5);
  expect(read(floors[0], "internal_heat_gain")).toBeCloseTo(14);
  expect(read("floor-1-meter", "power_kw")).toBeCloseTo(10, 1);
  command(floors[0], "SetOccupiedMode", { occupied: false });
  run(5);
  expect(read("floor-1-meter", "power_kw")).toBeCloseTo(2, 1);
  expect(read(floors[1], "internal_heat_gain")).toBeCloseTo(14);
});

test("common supply fans share makeup duty without stopping local recirculation", async () => {
  const { run, process, command, sum, runtime } = await boot();
  runtime.setMemberValue("bms-001", "occupancy_override", 1);
  run(180);
  const full = sum("makeup_air_m3h");
  expect(full).toBeCloseTo(0.2 * 1.699 * sum("supply_airflow_cfm"), 0);
  expect(full).toBeGreaterThan(0);
  command("motor-001", "Stop");
  run(60);
  expect(sum("makeup_air_m3h") / full).toBeCloseTo(0.5, 1);
  command("motor-002", "Stop");
  run(60);
  expect(sum("makeup_air_m3h")).toBeLessThan(1);
  expect(sum("supply_airflow_cfm")).toBeGreaterThan(8000);
  for (const id of floors)
    expect(process(id, "mixed_air_temp")).toBeCloseTo(process(id, "return_air_temp"), 2);
  for (const id of ["motor-001", "motor-002"]) command(id, "Start");
  run(60);
  balanced(sum("makeup_air_m3h"), full);
});

function balanced(actual: number, expected: number) {
  expect(expected).toBeGreaterThan(0);
  expect(Math.abs(actual - expected) / expected).toBeLessThan(0.01);
}

test("night heating needs circulation; a stopped loop removes coil heat and gas draw until restart", async () => {
  const { run, read, process, command, sum, graph, checkMeters } = await boot();
  for (const [id, member, unit] of [
    ["bms-001", "occupancy_pu", "pu"],
    ["bms-001", "ventilation_rpm", "rpm"],
    ["rtu-001", "zone_temperature", "degC"],
    ["rtu-001", "makeup_air_m3h", "m3/h"],
    ["rtu-001", "supply_airflow_cfm", "cfm"],
    ["chiller-001", "supply_temp", "degC"],
    ["boiler-001", "return_temperature", "degC"],
    ["rtu-001", "heating_delivered_kw", "kW"],
    ["rtu-001", "cooling_request_kw", "kW"],
    ["pump-001", "flow_rate", "m3/h"],
    ["boiler-001", "primary_flow_lpm", "L/min"],
    ["electric-main", "power_kw", "kW"],
    ["electric-main", "energy_kwh", "kWh"],
    ["gas-main", "flow_m3h", "m3/h"],
    ["gas-main", "totalized_m3", "m3"],
  ])
    expect(graph.getNode(id)?.memberDefs.get(member)?.unit, member).toBe(unit);
  const checkLoop = (seconds: number) => {
    let burnerKJ = 0;
    let coilKJ = 0;
    for (let i = 0; i < seconds; i++) {
      run(1);
      const heat = process("boiler-001", "heat_delivered_kw");
      const flow = process("boiler-001", "primary_flow_lpm");
      const delta =
        process("boiler-001", "supply_temperature") - process("boiler-001", "return_temperature");
      expect(0.06978 * flow * delta).toBeCloseTo(heat, 2);
      burnerKJ += heat;
      coilKJ += sum("heating_delivered_kw");
    }
    return burnerKJ - coilKJ;
  };
  run(1);
  const coldReturn = process("boiler-001", "return_temperature");
  const retained = checkLoop(899);
  expect(process("boiler-001", "return_temperature")).toBeGreaterThan(55);
  balanced(retained, 418.7 * (process("boiler-001", "return_temperature") - coldReturn));
  run(300);
  checkMeters();
  expect(sum("heating_delivered_kw")).toBeGreaterThan(8);
  balanced(sum("heating_delivered_kw"), process("boiler-001", "heat_delivered_kw"));
  balanced(process("boiler-001", "primary_flow_lpm") * 0.06, process("pump-002", "flow_rate"));
  expect(process("pump-001", "flow_rate")).toBe(0);
  expect(read("chiller-001", "compressor_starts")).toBe(0);
  const warm = process("rtu-001", "zone_temperature");
  expect(warm).toBeGreaterThan(16);
  expect(warm).toBeLessThan(18);
  command("pump-002", "Stop");
  run(15);
  expect(sum("heating_delivered_kw")).toBe(0);
  expect(read("gas-main", "flow_m3h")).toBe(0);
  run(240);
  expect(process("rtu-001", "zone_temperature")).toBeLessThan(warm - 1);
  expect(sum("heating_request_kw")).toBeGreaterThan(40);
  command("pump-002", "Start");
  checkLoop(30);
  expect(read("gas-main", "flow_m3h")).toBeGreaterThan(1);
  run(300);
  expect(process("rtu-001", "zone_temperature")).toBeGreaterThan(warm - 0.5);
  balanced(read("gas-main", "totalized_m3"), read("boiler-001", "fuel_consumed_total"));
});

test("occupied floors lose cooling on compressor failure and recover after reset", async () => {
  const { scheduler, run, read, process, command, runtime, sum, checkMeters } = await boot();
  const checkCooling = (seconds: number) => {
    let extractionKJ = 0;
    let coilKJ = 0;
    for (let i = 0; i < seconds; i++) {
      const water = process("chiller-001", "supply_temp");
      run(1);
      for (const id of floors) {
        const airflow = process(id, "supply_airflow_cfm");
        const approach = process(id, "mixed_air_temp") - water;
        expect(process(id, "cooling_delivered_kw")).toBeLessThanOrEqual(
          0.00057 * airflow * Math.max(0, approach) + 1e-6,
        );
      }
      const load = process("chiller-001", "cooling_load_kw");
      const flow = process("chiller-001", "coolant_flow_rate");
      expect(flow * 0.06978 * process("chiller-001", "load_delta_t")).toBeCloseTo(load, 2);
      extractionKJ += load;
      coilKJ += sum("cooling_delivered_kw");
    }
    return extractionKJ - coilKJ;
  };
  scheduler.setTimeMultiplier(1000);
  run(32);
  scheduler.setTimeMultiplier(1);
  run(399);
  expect(read("bms-001", "occupancy_pu")).toBe(0.5);
  const early = read("electric-main", "power_kw");
  run(6);
  expect(read("bms-001", "occupancy_pu")).toBe(1);
  expect(read("electric-main", "power_kw")).toBeGreaterThan(early + 10);
  const warmSupply = process("chiller-001", "supply_temp");
  const pullDown = checkCooling(600);
  expect(process("chiller-001", "supply_temp")).toBeLessThan(8);
  balanced(pullDown, 418.7 * (warmSupply - process("chiller-001", "supply_temp")));
  run(3000);
  checkMeters();
  for (const id of floors) {
    expect(
      Math.abs(read(id, "outdoor_air_temp") - read("weather-001", "dry_bulb_temp")),
    ).toBeLessThan(0.6);
    expect(read(id, "compressor_stage1_tag")).toBe(0);
    expect(read(id, "cooling_delivered_kw")).toBeGreaterThan(2);
  }
  expect(sum("cooling_delivered_kw")).toBeGreaterThan(10);
  balanced(sum("cooling_delivered_kw"), process("chiller-001", "cooling_load_kw"));
  balanced(process("chiller-001", "coolant_flow_rate") * 0.06, process("pump-001", "flow_rate"));
  expect(read("gas-main", "flow_m3h")).toBe(0);
  const cool = process("rtu-001", "zone_temperature");
  expect(cool).toBeGreaterThan(24);
  expect(cool).toBeLessThan(26);
  runtime.triggerFault("chiller-001", "compressor_failure");
  run(15);
  expect(sum("cooling_delivered_kw")).toBe(0);
  expect(process("pump-001", "flow_rate")).toBe(0);
  run(200);
  expect(process("rtu-001", "zone_temperature")).toBeGreaterThan(cool + 1);
  expect(sum("cooling_request_kw")).toBeGreaterThan(40);
  command("chiller-001", "ResetFault");
  checkCooling(15);
  expect(sum("cooling_delivered_kw")).toBeGreaterThan(40);
  run(300);
  expect(process("rtu-001", "zone_temperature")).toBeLessThan(cool + 0.5);
  runtime.setMemberValue("bms-001", "occupancy_override", 0);
  run(15);
  expect(sum("cooling_request_kw")).toBe(0);
  expect(process("chiller-001", "cooling_load_kw")).toBe(0);
  expect(process("pump-001", "flow_rate")).toBe(0);
  expect(read("electric-main", "power_kw")).toBeLessThan(early);
  runtime.setMemberValue("bms-001", "occupancy_override", -1);
  run(30);
  expect(sum("cooling_delivered_kw")).toBeGreaterThan(10);
}, 15000);
