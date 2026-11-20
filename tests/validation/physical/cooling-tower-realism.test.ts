import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const SEED = 42;
const TICK_S = 60;
const TICKS_PER_HOUR = 3600 / TICK_S;
const SETPOINT = 29.4;

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
}

interface TowerSpawn {
  readonly id: string;
  readonly parameterOverrides?: Record<string, number>;
  readonly inputBindings?: Record<string, { asset: string; member: string }>;
}

async function createStack(
  towers: readonly TowerSpawn[],
  chillers: readonly string[] = [],
  seed = SEED,
): Promise<Stack> {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(seed), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: TICK_S },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "cooling-tower.asset.yaml")));
  if (chillers.length > 0) {
    runtime.registerModel(
      await loadAssetModel(resolve(MODELS_DIR, "industrial-chiller.asset.yaml")),
    );
  }
  for (const id of chillers) {
    runtime.spawn("industrial-chiller", 1, {
      assetName: id,
      parameterOverrides: { cooling_capacity_kw: 200 },
    });
  }
  for (const tower of towers) {
    runtime.spawn("cooling-tower", 1, {
      assetName: tower.id,
      parameterOverrides: tower.parameterOverrides,
      inputBindings: tower.inputBindings,
    });
  }
  return { graph, runtime, scheduler };
}

function val(s: Stack, member: string, assetId = "ct"): number {
  const v = s.graph.getNode(assetId)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function collect(
  s: Stack,
  members: readonly string[],
  ticks: number,
  assetId = "ct",
): Map<string, number[]> {
  const out = new Map(members.map((m) => [m, [] as number[]]));
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    for (const m of members) out.get(m)?.push(val(s, m, assetId));
  }
  return out;
}

function series(samples: Map<string, number[]>, member: string): number[] {
  const values = samples.get(member);
  if (!values) throw new Error(`${member} not collected`);
  return values;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

function median(a: readonly number[]): number {
  const sorted = [...a].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

describe("cooling-tower realism", () => {
  test("holds the cold-water setpoint while the fan modulates; range follows the heat load", async () => {
    const s = await createStack([{ id: "ct" }]);
    run(s, 2 * TICKS_PER_HOUR);
    const members = [
      "supply_temp",
      "wet_bulb_temp",
      "fan_speed_pct",
      "range_k",
      "heat_rejected_kw",
      "condenser_water_flow",
    ];
    const d = collect(s, members, 48 * TICKS_PER_HOUR);
    const supply = series(d, "supply_temp");
    const wetBulb = series(d, "wet_bulb_temp");
    const fan = series(d, "fan_speed_pct");

    const modulating = supply.filter((_, i) => (fan[i] ?? 0) > 35 && (fan[i] ?? 0) < 95);
    expect(modulating.length).toBeGreaterThan(TICKS_PER_HOUR);
    expect(Math.abs(median(modulating) - SETPOINT)).toBeLessThan(0.6);
    // Cold water never reaches the wet-bulb.
    expect(Math.min(...supply.map((v, i) => v - (wetBulb[i] ?? 0)))).toBeGreaterThan(1);

    const heat = series(d, "heat_rejected_kw");
    const flow = series(d, "condenser_water_flow");
    const rangeError = series(d, "range_k").map(
      (r, i) => r - (heat[i] ?? 0) / (1.163 * (flow[i] ?? 1)),
    );
    expect(Math.abs(median(rangeError))).toBeLessThan(0.3);
    // 60 % mean load on a 5.6 K design range
    expect(mean(series(d, "range_k"))).toBeGreaterThan(2.6);
    expect(mean(series(d, "range_k"))).toBeLessThan(4.2);
  });

  test("on a hot day the fan saturates and cold water rises to wet-bulb + full-fan approach", async () => {
    const s = await createStack([
      { id: "ct", parameterOverrides: { design_wet_bulb_c: 30, load_factor: 1 } },
    ]);
    run(s, 2 * TICKS_PER_HOUR);
    const d = collect(
      s,
      ["supply_temp", "fan_speed_pct", "approach_k", "full_fan_approach_k"],
      24 * TICKS_PER_HOUR,
    );
    const fan = series(d, "fan_speed_pct");
    const saturated = fan.map((v, i) => (v >= 99 ? i : -1)).filter((i) => i >= 0);
    expect(saturated.length).toBeGreaterThan(6 * TICKS_PER_HOUR);

    const approach = series(d, "approach_k");
    const fullFan = series(d, "full_fan_approach_k");
    const gap = saturated.map((i) => (approach[i] ?? 0) - (fullFan[i] ?? 0));
    expect(Math.abs(median(gap))).toBeLessThan(0.6);
    expect(Math.max(...series(d, "supply_temp"))).toBeGreaterThan(SETPOINT + 1.5);
  });

  test("fill fouling widens the approach, so the fan runs faster and draws more power", async () => {
    const members = ["fan_speed_pct", "fan_power_kw", "full_fan_approach_k"];
    const healthy = await createStack([{ id: "ct" }]);
    const fouled = await createStack([{ id: "ct" }]);
    expect(fouled.runtime.maintainAsset("ct", { reason: "manual", stage: "critical" })).toBe(true);
    run(healthy, 2 * TICKS_PER_HOUR);
    run(fouled, 2 * TICKS_PER_HOUR);
    const h = collect(healthy, members, 24 * TICKS_PER_HOUR);
    const f = collect(fouled, members, 24 * TICKS_PER_HOUR);

    const approachRatio =
      mean(series(f, "full_fan_approach_k")) / mean(series(h, "full_fan_approach_k"));
    expect(approachRatio).toBeGreaterThan(1.4);
    expect(mean(series(f, "fan_speed_pct"))).toBeGreaterThan(mean(series(h, "fan_speed_pct")) + 10);
    expect(mean(series(f, "fan_power_kw"))).toBeGreaterThan(1.5 * mean(series(h, "fan_power_kw")));
  });

  test("makeup replaces evaporation at the cycles of concentration; blowdown cycles conductivity", async () => {
    const s = await createStack([{ id: "ct" }]);
    run(s, 1);
    const makeup0 = val(s, "makeup_water_total");
    const d = collect(
      s,
      ["evaporation_rate", "heat_rejected_kw", "blowdown_valve_open", "conductivity_us_cm"],
      48 * TICKS_PER_HOUR,
    );
    // Evaporation: ~85 % of the heat as latent heat at ~2430 kJ/kg
    const evaporation = series(d, "evaporation_rate");
    const heat = series(d, "heat_rejected_kw");
    expect(mean(evaporation) / mean(heat)).toBeCloseTo(0.00126, 5);

    // Makeup = evaporation x COC / (COC - 1), COC = basin / makeup conductivity
    const conductivity = series(d, "conductivity_us_cm");
    const coc = mean(conductivity) / 450;
    const evaporatedM3 = evaporation.reduce((a, v) => a + v, 0) * (TICK_S / 3600);
    const makeupM3 = val(s, "makeup_water_total") - makeup0;
    expect(makeupM3 / (evaporatedM3 * (coc / (coc - 1)))).toBeGreaterThan(0.9);
    expect(makeupM3 / (evaporatedM3 * (coc / (coc - 1)))).toBeLessThan(1.1);

    const valve = series(d, "blowdown_valve_open");
    const opens = valve.filter((v, i) => i > 0 && v === 1 && valve[i - 1] === 0).length;
    expect(opens).toBeGreaterThanOrEqual(2);
    expect(Math.min(...conductivity)).toBeGreaterThan(1800 - 300);
    expect(Math.max(...conductivity)).toBeLessThan(1800 + 100);
  });

  test("a stuck makeup valve draws the 8 m3 basin down by the water lost; it refills after", async () => {
    const s = await createStack([{ id: "ct" }]);
    run(s, 12 * TICKS_PER_HOUR);
    const before = val(s, "basin_level_pct");
    s.runtime.triggerFault("ct", "makeup_valve_stuck");
    const stuck = collect(
      s,
      ["basin_level_pct", "makeup_rate", "evaporation_rate", "blowdown_rate"],
      2 * TICKS_PER_HOUR - 2,
    );
    expect(Math.max(...series(stuck, "makeup_rate").slice(5))).toBeLessThan(0.05);
    const lostM3 =
      (series(stuck, "evaporation_rate").reduce((a, v) => a + v, 0) +
        series(stuck, "blowdown_rate").reduce((a, v) => a + v, 0)) *
      (TICK_S / 3600);
    const drop = before - (series(stuck, "basin_level_pct").at(-1) ?? before);
    expect(drop).toBeGreaterThan(3);
    expect(drop / ((lostM3 / 8) * 100)).toBeGreaterThan(0.85);
    expect(drop / ((lostM3 / 8) * 100)).toBeLessThan(1.15);

    run(s, 2 * TICKS_PER_HOUR);
    expect(Math.abs(val(s, "basin_level_pct") - before)).toBeLessThan(3);
  });

  test("a fan motor trip stops the fan and warms the cold water until it auto-resets", async () => {
    const s = await createStack([{ id: "ct" }]);
    run(s, 14 * TICKS_PER_HOUR);
    expect(val(s, "fan_speed_pct")).toBeGreaterThan(30);
    s.runtime.triggerFault("ct", "fan_motor_trip");
    const trip = collect(s, ["fan_speed_pct", "supply_temp"], 19);
    expect(series(trip, "fan_speed_pct").at(-1)).toBe(0);
    expect(Math.max(...series(trip, "supply_temp"))).toBeGreaterThan(SETPOINT + 3);

    const after = collect(s, ["fan_speed_pct"], 10);
    expect(Math.max(...series(after, "fan_speed_pct"))).toBeGreaterThan(30);
  });

  test("bound chiller loads set the heat rejected; shared weather follows the lead tower", async () => {
    const s = await createStack(
      [
        {
          id: "ct",
          parameterOverrides: { demand_follow: 1 },
          inputBindings: {
            load_a_kw: { asset: "ch1", member: "cooling_load_kw" },
            load_b_kw: { asset: "ch1", member: "power_draw" },
            load_c_kw: { asset: "ch2", member: "cooling_load_kw" },
            load_d_kw: { asset: "ch2", member: "power_draw" },
          },
        },
        {
          id: "ct2",
          parameterOverrides: { shared_weather: 1 },
          inputBindings: { weather_wet_bulb_temp: { asset: "ct", member: "wet_bulb_temp" } },
        },
      ],
      ["ch1", "ch2"],
    );
    run(s, 10);
    const errors: number[] = [];
    const weatherGaps: number[] = [];
    for (let i = 0; i < 6 * TICKS_PER_HOUR; i++) {
      s.scheduler.tick();
      const loads =
        val(s, "cooling_load_kw", "ch1") +
        val(s, "power_draw", "ch1") +
        val(s, "cooling_load_kw", "ch2") +
        val(s, "power_draw", "ch2");
      errors.push(val(s, "heat_rejected_kw") / loads - 1);
      weatherGaps.push(Math.abs(val(s, "wet_bulb_temp", "ct2") - val(s, "wet_bulb_temp")));
    }
    // ~120 kW of condenser heat from two 200 kW chillers at half load
    expect(val(s, "heat_rejected_kw")).toBeGreaterThan(80);
    expect(Math.abs(median(errors))).toBeLessThan(0.03);
    expect(median(weatherGaps)).toBeLessThan(0.3);
  });
});
