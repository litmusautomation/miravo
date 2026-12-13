import { expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const SUBSTATIONS = [
  ["sub-hospital-001", 4, 28],
  ["sub-university-001", 10, 38],
  ["sub-residential-001", 18, 18],
  ["sub-office-001", 28, 9],
] as const;

test("cooling and recovery travel by displaced volume and pipe charge tracks both inventories", async () => {
  const { scheduler, runtime, read, errors } = await bootTemplate(
    builtinTemplatePath("district-heating"),
    { seed: 20261004, timeMultiplier: 1 },
  );
  const header = () => read("accumulator-001", "liquid_temperature");
  const inventory = () =>
    SUBSTATIONS.reduce((total, [id, minutes, nominal]) => {
      let sum = 0;
      for (let i = 1; i <= 6; i++)
        sum += read(id, `supply_cell_${i}`) + read(id, `return_cell_${i}`);
      return total + (1.163 * ((minutes * nominal) / 60) * sum) / 6;
    }, 0);
  for (let i = 0; i < 3600; i++) scheduler.tick();
  expect(header()).toBeCloseTo(90, 0);
  const start = inventory();
  let charge = 0;
  for (const command of ["Stop", "Start"] as const) {
    for (const id of ["boiler-001", "boiler-002", "boiler-003"]) {
      expect(invokeMethod(id, command, {}, runtime).success).toBe(true);
    }
    const stopped = command === "Stop";
    const crossed = (temperature: number) => (stopped ? temperature < 80 : temperature > 80);
    const arrivals = new Map<string, number>();
    const volume = new Map<string, number>();
    let departure = 0;
    for (let seconds = 1; seconds <= (stopped ? 7200 : 10800); seconds++) {
      scheduler.tick();
      if (!departure && crossed(header())) departure = seconds;
      for (const [id] of SUBSTATIONS) {
        charge += read(id, "pipe_charge_kw") / 3600;
        if (!departure || arrivals.has(id)) continue;
        volume.set(id, (volume.get(id) ?? 0) + read(id, "primary_flow") / 3600);
        if (crossed(read(id, "primary_supply_temp"))) arrivals.set(id, seconds);
      }
    }
    expect(departure).toBeGreaterThan(120);
    let last = departure;
    for (const [id, minutes, nominal] of SUBSTATIONS) {
      const arrival = arrivals.get(id) ?? 0;
      expect(arrival, id).toBeGreaterThan(last);
      last = arrival;
      const exchanges = (volume.get(id) ?? 0) / ((minutes * nominal) / 60);
      expect(exchanges, id).toBeWithin(0.4, 1.6);
      const fraction = read(id, "heat_delivered_kw") / read(id, "heat_demand_kw");
      if (stopped) expect(fraction).toBeLessThan(0.2);
      else expect(fraction).toBeGreaterThan(0.99);
    }
    expect(charge).toBeCloseTo(inventory() - start, 5);
    if (stopped) {
      expect(header()).toBeLessThan(60);
      expect(charge).toBeLessThan(-300);
    } else {
      expect(header()).toBeCloseTo(90, 0);
      expect(Math.abs(charge)).toBeLessThan(100);
    }
  }
  expect(errors).toEqual([]);
}, 30000);
