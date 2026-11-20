import { describe, expect, test } from "bun:test";
import { bootTemplate, builtinTemplatePath } from "../template-stack.ts";

const SEED = 20261004;
const TIME_MULTIPLIER = 10;
const TICK_S = 10;
const SETTLE_TICKS = 360;
const RUN_TICKS = 420;
const SUBSTATIONS = [
  ["sub-hospital-001", 4],
  ["sub-university-001", 10],
  ["sub-residential-001", 18],
  ["sub-office-001", 28],
] as const;

type Series = Record<string, number[]>;

async function run(injectFault: boolean): Promise<Series> {
  const stack = await bootTemplate(builtinTemplatePath("district-heating"), {
    seed: SEED,
    timeMultiplier: TIME_MULTIPLIER,
  });
  for (let i = 0; i < SETTLE_TICKS; i++) stack.scheduler.tick();
  if (injectFault) stack.runtime.triggerFault("boiler-001", "scale_buildup");

  const series: Series = { boiler: [] };
  for (const [id] of SUBSTATIONS) series[id] = [];
  for (let i = 0; i < RUN_TICKS; i++) {
    stack.scheduler.tick();
    series["boiler"]?.push(stack.read("boiler-001", "supply_temperature"));
    for (const [id] of SUBSTATIONS) series[id]?.push(stack.read(id, "primary_supply_temp"));
  }
  expect(stack.errors).toEqual([]);
  return series;
}

function effect(faulted: Series, healthy: Series, key: string): number[] {
  return (faulted[key] ?? []).map((v, i) => v - (healthy[key]?.[i] ?? 0));
}

function arrivalSeconds(diff: readonly number[]): number {
  return (diff.findIndex((d) => d < -2) + 1) * TICK_S;
}

describe("District heating: boiler fault travels down the network", () => {
  test("a boiler supply drop reaches each substation after its own pipe delay, hospital first", async () => {
    const faulted = await run(true);
    const healthy = await run(false);

    const boilerEffect = effect(faulted, healthy, "boiler");
    // scale_buildup: supply x0.93 for 900 s (about -6 K at the 90 degC plant setpoint)
    expect(Math.min(...boilerEffect)).toBeLessThan(-5);
    expect(Math.min(...boilerEffect)).toBeGreaterThan(-7.5);
    expect(arrivalSeconds(boilerEffect)).toBeLessThanOrEqual(20);

    const arrivals = SUBSTATIONS.map(([id]) => arrivalSeconds(effect(faulted, healthy, id)));
    // pipe delay + ~1 substep + ~50 s for the 60 s pipe response to cross -2 K of the -6 K drop
    // (the 3 % parameter variation moves each delay by under 10 s)
    const [hospital = 0, university = 0, residential = 0, office = 0] = arrivals;
    expect(hospital).toBeGreaterThanOrEqual(240);
    expect(hospital).toBeLessThanOrEqual(330);
    expect(university).toBeGreaterThanOrEqual(600);
    expect(university).toBeLessThanOrEqual(700);
    expect(residential).toBeGreaterThanOrEqual(1080);
    expect(residential).toBeLessThanOrEqual(1180);
    expect(office).toBeGreaterThanOrEqual(1680);
    expect(office).toBeLessThanOrEqual(1780);
  });

  test("nothing arrives early, the near substation recovers before the far one is hit", async () => {
    const faulted = await run(true);
    const healthy = await run(false);
    const hospital = effect(faulted, healthy, "sub-hospital-001");
    const office = effect(faulted, healthy, "sub-office-001");

    expect(Math.max(...hospital.slice(0, 20).map(Math.abs))).toBeLessThan(0.05);
    expect(Math.max(...office.slice(0, 160).map(Math.abs))).toBeLessThan(0.05);
    expect(Math.abs(hospital[190] ?? 99)).toBeLessThan(0.3);
    expect(Math.abs(office[190] ?? 99)).toBeGreaterThan(2);
    expect(Math.abs(office[RUN_TICKS - 1] ?? 99)).toBeLessThan(0.3);
  });
});
