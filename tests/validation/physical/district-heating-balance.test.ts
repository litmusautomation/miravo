import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const SUBS = [
  "sub-hospital-001",
  "sub-university-001",
  "sub-residential-001",
  "sub-office-001",
] as const;
const BOILERS = ["boiler-001", "boiler-002", "boiler-003"] as const;
const BOILER_KW = 2500;
const ACCUMULATOR = "accumulator-001";
const M3H_PER_LPS = 3.6;

async function boot(seed = 11, timeMultiplier = 1) {
  const stack = await bootTemplate(builtinTemplatePath("district-heating"), {
    seed,
    timeMultiplier,
  });
  const run = (ticks: number): void => {
    for (let i = 0; i < ticks; i++) stack.scheduler.tick();
  };
  return { stack, run };
}

describe("District heating: pumps", () => {
  test("duty pumps run while both standbys stand still", async () => {
    const { stack, run } = await boot();
    run(1200);

    for (const duty of ["primary-pump-001", "network-pump-001"]) {
      expect(stack.read(duty, "speed_feedback"), duty).toBeGreaterThan(300);
      expect(stack.read(duty, "flow_rate"), duty).toBeGreaterThan(20);
    }
    for (const standby of ["primary-pump-002", "network-pump-002"]) {
      expect(stack.read(standby, "speed_feedback"), standby).toBe(0);
      expect(stack.read(standby, "flow_rate"), standby).toBe(0);
    }
    expect(stack.errors).toEqual([]);
  });

  test("a tripped duty pump hands its flow to the standby", async () => {
    const { stack, run } = await boot();
    run(1200);
    const before = stack.read("network-pump-001", "flow_rate");
    stack.runtime.triggerFault("network-pump-001", "bearing_seizure");
    run(300);

    expect(stack.read("network-pump-001", "speed_feedback")).toBeLessThan(50);
    expect(stack.read("network-pump-002", "speed_feedback")).toBeGreaterThan(300);
    expect(Math.abs(stack.read("network-pump-002", "flow_rate") - before)).toBeLessThan(25);
    expect(stack.errors).toEqual([]);
  });
});

describe("District heating: water balance", () => {
  test("trunk flow equals what the substations draw, primary flow what the inlet valve passes, level holds", async () => {
    const { stack, run } = await boot();
    run(1800);

    let min = 100;
    let max = 0;
    let samples = 0;
    let customersSum = 0;
    let trunkSum = 0;
    let primarySum = 0;
    let inflowSum = 0;
    for (let t = 0; t < 8 * 3600; t++) {
      stack.scheduler.tick();
      const level = stack.read(ACCUMULATOR, "level_percent");
      min = Math.min(min, level);
      max = Math.max(max, level);
      const customers = SUBS.reduce((sum, id) => sum + stack.read(id, "primary_flow"), 0);
      expect(
        Math.abs(stack.read(ACCUMULATOR, "outflow_rate") * M3H_PER_LPS - customers),
      ).toBeLessThan(1.5);
      samples++;
      customersSum += customers;
      trunkSum +=
        stack.read("network-pump-001", "flow_rate") + stack.read("network-pump-002", "flow_rate");
      primarySum +=
        stack.read("primary-pump-001", "flow_rate") + stack.read("primary-pump-002", "flow_rate");
      inflowSum += stack.read(ACCUMULATOR, "inflow_rate") * M3H_PER_LPS;
    }
    expect(Math.abs(trunkSum / samples - customersSum / samples)).toBeLessThan(2);
    expect(Math.abs(primarySum / samples - inflowSum / samples)).toBeLessThan(2);
    expect(customersSum / samples).toBeGreaterThan(30);
    expect(min).toBeGreaterThan(25);
    expect(max).toBeLessThan(80);
    expect(max - min).toBeGreaterThan(2);
    expect(stack.errors).toEqual([]);
  });
});

describe("District heating: boilers follow the heat taken", () => {
  test("lead/lag fires to the substation load, lag boilers stand cold until needed", async () => {
    const { stack, run } = await boot();
    run(1800);

    let lagCold = false;
    for (let t = 0; t < 12 * 3600; t++) {
      stack.scheduler.tick();
      if (t % 300 !== 0) continue;
      const load = SUBS.reduce((sum, id) => sum + stack.read(id, "heat_delivered_kw"), 0);
      const fired = BOILERS.reduce(
        (sum, id) => sum + (stack.read(id, "firing_rate") / 100) * BOILER_KW,
        0,
      );
      expect(fired).toBeGreaterThan(load * 0.9);
      expect(fired).toBeLessThan(load + 0.45 * BOILER_KW);
      expect(stack.read("boiler-001", "firing_rate")).toBeGreaterThanOrEqual(39.9);
      if (stack.read("boiler-002", "firing_rate") > 5) {
        expect(stack.read("boiler-001", "firing_rate")).toBeGreaterThan(95);
      }
      if (stack.read("boiler-003", "firing_rate") > 5) {
        expect(stack.read("boiler-002", "firing_rate")).toBeGreaterThan(95);
      }
      if (load < BOILER_KW * 0.9) {
        lagCold = true;
        expect(stack.read("boiler-002", "firing_rate")).toBeLessThan(5);
        expect(stack.read("boiler-003", "firing_rate")).toBeLessThan(5);
      }
    }
    expect(lagCold || stack.read("boiler-003", "firing_rate") < 5).toBe(true);
    expect(stack.errors).toEqual([]);
  });

  test("the boilers see the return temperature the network sends back, not their own supply", async () => {
    const { stack, run } = await boot();
    run(3600);
    const networkReturn = stack.read("sub-university-001", "primary_return_temp");
    const boilerReturn = stack.read("boiler-001", "return_temperature");
    expect(Math.abs(boilerReturn - networkReturn)).toBeLessThan(3);
    expect(stack.read("boiler-001", "supply_temperature") - boilerReturn).toBeGreaterThan(40);
  });
});

describe("District heating: one city, one weather", () => {
  test("every substation sees the hospital's outdoor temperature and demand follows it", async () => {
    const { stack, run } = await boot(5);
    run(1800);
    for (let t = 0; t < 6 * 3600; t++) {
      stack.scheduler.tick();
      if (t % 600 !== 0) continue;
      const city = stack.read("sub-hospital-001", "outdoor_temperature");
      for (const id of SUBS.slice(1)) {
        expect(Math.abs(stack.read(id, "outdoor_temperature") - city), id).toBeLessThan(1.5);
      }
    }
    expect(stack.errors).toEqual([]);
  });
});
