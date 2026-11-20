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

/**
 * Water-cooled chiller validation: an industrial-chiller bound to a cooling-tower.
 *
 * The chiller's condenser_entering_temp_c reads the tower's supply_temp; the tower's
 * load_a_kw / load_b_kw read the chiller's cooling_load_kw / power_draw (condenser heat =
 * cooling + compressor work). Hotter wet-bulb weather must raise the chiller's discharge
 * pressure and electrical power, and an unbound chiller must stay at its air-cooled design.
 *
 * One tick = 60 simulated seconds.
 *
 * Run: bun test tests/validation/physical/chiller-condenser-water.test.ts
 */

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const SEED = 42;
const TICK_S = 60;
const TICKS_PER_HOUR = 3600 / TICK_S;

interface Stack {
  readonly graph: AssetGraph;
  readonly scheduler: Scheduler;
}

async function createStack(
  towerParams: Record<string, number> | undefined,
  bindCondenser: boolean,
): Promise<Stack> {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: TICK_S },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "cooling-tower.asset.yaml")));
  runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "industrial-chiller.asset.yaml")));
  runtime.spawn("industrial-chiller", 1, {
    assetName: "ch",
    parameterOverrides: { cooling_capacity_kw: 200 },
    inputBindings: bindCondenser
      ? { condenser_entering_temp_c: { asset: "ct", member: "supply_temp" } }
      : undefined,
  });
  runtime.spawn("cooling-tower", 1, {
    assetName: "ct",
    parameterOverrides: { demand_follow: 1, ...towerParams },
    inputBindings: {
      load_a_kw: { asset: "ch", member: "cooling_load_kw" },
      load_b_kw: { asset: "ch", member: "power_draw" },
    },
  });
  return { graph, scheduler };
}

function val(s: Stack, member: string, assetId: string): number {
  const v = s.graph.getNode(assetId)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

interface Summary {
  readonly discharge: number;
  readonly power: number;
  readonly cooling: number;
  readonly supply: number;
  readonly condenserOffset: number;
}

async function runScenario(
  towerParams: Record<string, number> | undefined,
  bindCondenser = true,
): Promise<Summary> {
  const s = await createStack(towerParams, bindCondenser);
  for (let i = 0; i < 2 * TICKS_PER_HOUR; i++) s.scheduler.tick();
  const rows: Summary[] = [];
  for (let i = 0; i < 6 * TICKS_PER_HOUR; i++) {
    s.scheduler.tick();
    rows.push({
      discharge: val(s, "refrigerant_pressure_discharge", "ch"),
      power: val(s, "power_draw", "ch"),
      cooling: val(s, "cooling_load_kw", "ch"),
      supply: val(s, "supply_temp", "ct"),
      condenserOffset: val(s, "condenser_offset_k", "ch"),
    });
  }
  return {
    discharge: mean(rows.map((r) => r.discharge)),
    power: mean(rows.map((r) => r.power)),
    cooling: mean(rows.map((r) => r.cooling)),
    supply: mean(rows.map((r) => r.supply)),
    condenserOffset: mean(rows.map((r) => r.condenserOffset)),
  };
}

// High design approach (max 10 K in the model): at this tower size the hot day saturates the fan.
const TOWER = { rated_heat_rejection_kw: 135, design_approach_k: 6 };

describe("chiller condenser water", () => {
  test("hotter wet-bulb weather raises chiller discharge pressure and power through the tower supply", async () => {
    const mild = await runScenario({ ...TOWER, design_wet_bulb_c: 18 });
    const hot = await runScenario({ ...TOWER, design_wet_bulb_c: 32 });

    // The tower runs out of fan headroom on the hot day, so its supply (the chiller's condenser
    // entering water) is several K warmer.
    const supplyRise = hot.supply - mild.supply;
    expect(supplyRise).toBeGreaterThan(3);
    expect(supplyRise).toBeLessThan(5);
    // The chiller sees that supply as its condenser offset from the 35 degC design point
    expect(hot.condenserOffset - mild.condenserOffset).toBeCloseTo(supplyRise, 0);
    // Discharge pressure: +0.35 bar per K of condenser water
    expect(hot.discharge - mild.discharge).toBeGreaterThan(0.35 * supplyRise - 0.15);
    expect(hot.discharge - mild.discharge).toBeLessThan(0.35 * supplyRise + 0.15);
    // Compressor power: +2.5 % per K on the compressor share of the ~24 kW draw
    expect(hot.power / mild.power).toBeGreaterThan(1.08);
    expect(hot.power / mild.power).toBeLessThan(1.13);
    expect(hot.cooling).toBeCloseTo(mild.cooling, 6);
  });

  test("tower water near 29 degC lets the chiller run lower head and cheaper than the air-cooled design", async () => {
    const water = await runScenario({ ...TOWER, design_wet_bulb_c: 18 });
    const air = await runScenario({ ...TOWER, design_wet_bulb_c: 18 }, false);

    expect(air.condenserOffset).toBe(0);
    expect(water.supply).toBeGreaterThan(28);
    expect(water.supply).toBeLessThan(30);
    // ~6.5 K below the 35 degC design: ~2.3 bar lower head and ~15 % lower compressor power
    expect(air.discharge - water.discharge).toBeGreaterThan(1.9);
    expect(air.discharge - water.discharge).toBeLessThan(2.6);
    expect(water.power / air.power).toBeGreaterThan(0.82);
    expect(water.power / air.power).toBeLessThan(0.9);
  });

  test("an unbound chiller keeps its air-cooled design: condenser offset is exactly 0 every tick", async () => {
    const s = await createStack(undefined, false);
    for (let i = 0; i < 6 * TICKS_PER_HOUR; i++) {
      s.scheduler.tick();
      expect(val(s, "condenser_offset_k", "ch")).toBe(0);
    }
  });

  test("the tower rejects the chiller's cooling plus compressor work", async () => {
    const s = await createStack(TOWER, true);
    for (let i = 0; i < 2 * TICKS_PER_HOUR; i++) s.scheduler.tick();
    const errors: number[] = [];
    for (let i = 0; i < TICKS_PER_HOUR; i++) {
      s.scheduler.tick();
      const load = val(s, "cooling_load_kw", "ch") + val(s, "power_draw", "ch");
      errors.push(val(s, "heat_rejected_kw", "ct") / load - 1);
    }
    expect(Math.abs(mean(errors))).toBeLessThan(0.03);
  });
});
