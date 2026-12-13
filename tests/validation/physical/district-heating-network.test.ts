import { expect, test } from "bun:test";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const SUBSTATIONS = [
  ["sub-hospital-001", 4],
  ["sub-university-001", 10],
  ["sub-residential-001", 18],
  ["sub-office-001", 28],
] as const;

test("stored heat runs down after a plant shutdown; cooling and recovery travel in pipe order", async () => {
  const { scheduler, runtime, read, errors } = await bootTemplate(
    builtinTemplatePath("district-heating"),
    {
      seed: 20261004,
      timeMultiplier: 10,
    },
  );
  const header = () => read("accumulator-001", "liquid_temperature");
  for (let i = 0; i < 360; i++) scheduler.tick();
  expect(header()).toBeCloseTo(90, 0);
  for (const command of ["Stop", "Start"] as const) {
    for (const id of ["boiler-001", "boiler-002", "boiler-003"]) {
      expect(invokeMethod(id, command, {}, runtime).success).toBe(true);
    }
    const stopped = command === "Stop";
    const crossed = (temperature: number) => (stopped ? temperature < 88 : temperature > 80);
    const arrivals = new Map<string, number>();
    let departure = 0;
    for (let seconds = 10; seconds <= (stopped ? 7200 : 10800); seconds += 10) {
      scheduler.tick();
      if (!departure && crossed(header())) departure = seconds;
      for (const [id, minutes] of SUBSTATIONS) {
        const supply = read(id, "primary_supply_temp");
        if (stopped && seconds < minutes * 60) expect(Math.abs(supply - 89)).toBeLessThan(0.05);
        if (!arrivals.has(id) && crossed(supply + 1)) arrivals.set(id, seconds);
      }
    }
    expect(departure).toBeGreaterThan(120);
    for (const [id, minutes] of SUBSTATIONS) {
      const lag = (arrivals.get(id) ?? 0) - departure;
      expect(lag, id).toBeGreaterThanOrEqual(minutes * 60 + 40);
      expect(lag, id).toBeLessThanOrEqual(minutes * 60 + 80);
      const fraction = read(id, "heat_delivered_kw") / read(id, "heat_demand_kw");
      if (stopped) expect(fraction).toBeLessThan(0.2);
      else expect(fraction).toBeGreaterThan(0.99);
    }
    if (stopped) expect(header()).toBeLessThan(60);
    else expect(header()).toBeCloseTo(90, 0);
  }
  expect(errors).toEqual([]);
}, 20000);
