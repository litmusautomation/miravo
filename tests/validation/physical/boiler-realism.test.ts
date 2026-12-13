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
 * Physical realism validation for the hot-water-boiler model.
 *
 * Loads the ACTUAL built-in boiler model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - Boiler thermal dynamics (first-order-lag response)
 * - Transport delay for return temperature
 * - Realistic CO emission levels (EN 267 / EN 303)
 * - Fuel flow proportional to firing rate
 *
 * Time constants in `hot-water-boiler.asset.yaml` (do not conflate process vs observation):
 * - **τ = 90 s** — `supply_temperature` process generator: `first-order-lag` on **supply_target**
 *   (the setpoint while running, ambient while stopped; primary outlet thermal response).
 * - **τ = 900 s** — `observation_effects.drift` on **supply_temperature**, **return_temperature**,
 *   and **flue_gas_temperature** (slow sensor drift timescale, not plant thermal mass).
 * - **τ = 300 s** — `observation_effects.drift` on **system_pressure** only (pressure transmitter
 *   drift), not a second boiler thermal time constant.
 *
 * Run: bun test tests/validation/physical/boiler-realism.test.ts
 */

const BOILER_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/hot-water-boiler.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;

interface SimStack {
  bus: ReturnType<typeof createEventBus>;
  graph: AssetGraph;
  runtime: AssetRuntime;
  scheduler: Scheduler;
  faultEngine: FaultEngine;
}

async function createBoilerStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides?: Record<string, number>,
): Promise<SimStack> {
  const model = await loadAssetModel(BOILER_MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(seed);
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn("hot-water-boiler", 1, { parameterOverrides });
  return { bus, graph, runtime, scheduler, faultEngine };
}

function getAssetId(graph: AssetGraph): string {
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No asset found");
  return id;
}

function getVal(graph: AssetGraph, id: string, member: string): number {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function getProcessVal(graph: AssetGraph, id: string, member: string): number {
  const v = graph.getNode(id)?.previousProcessValues.get(member);
  if (typeof v !== "number") throw new Error(`${member} process value not numeric: ${v}`);
  return v;
}

function runTicks(s: Scheduler, n: number): void {
  for (let i = 0; i < n; i++) s.tick();
}

function collect(s: Scheduler, g: AssetGraph, id: string, m: string, n: number): number[] {
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    s.tick();
    vals.push(getVal(g, id, m));
  }
  return vals;
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function std(a: number[]): number {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
}

function setBoilerFiring(rt: AssetRuntime, id: string, firingPercent: number): void {
  rt.setMemberValue(id, "firing_schedule", firingPercent);
  rt.setMemberValue(id, "run_command", firingPercent > 0);
}

describe("Boiler: Stopped State", () => {
  test("supply and return temperatures are near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 320);

    const supply = getVal(graph, id, "supply_temperature");
    expect(supply).toBeGreaterThan(20);
    expect(supply).toBeLessThan(25);

    const returnTemp = getVal(graph, id, "return_temperature");
    expect(returnTemp).toBeGreaterThan(20);
    expect(returnTemp).toBeLessThan(25);
  });

  test("fuel flow is zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 50);

    expect(getVal(graph, id, "fuel_flow")).toBe(0);
  });

  test("flue gas temperature is near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 180);

    const flue = getVal(graph, id, "flue_gas_temperature");
    expect(flue).toBeGreaterThan(20);
    expect(flue).toBeLessThan(35);
  });

  test("CO emission is zero when not firing", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 50);

    expect(getVal(graph, id, "co_emission")).toBe(0);
  });

  test("heated return and flue gas decay after shutdown instead of snapping", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 600);

    const hotReturn = getProcessVal(graph, id, "return_temperature");
    const hotFlue = getProcessVal(graph, id, "flue_gas_temperature");

    setBoilerFiring(runtime, id, 0);
    scheduler.tick();

    const returnAfterStop = getProcessVal(graph, id, "return_temperature");
    const flueAfterStop = getProcessVal(graph, id, "flue_gas_temperature");

    expect(returnAfterStop).toBeGreaterThan(22.5);
    expect(flueAfterStop).toBeGreaterThan(40);

    runTicks(scheduler, 180);
    const cooledReturn = getProcessVal(graph, id, "return_temperature");
    const cooledFlue = getProcessVal(graph, id, "flue_gas_temperature");

    expect(cooledReturn).toBeLessThan(hotReturn - 10);
    expect(cooledReturn).toBeGreaterThan(22);
    expect(cooledFlue).toBeLessThan(hotFlue - 100);
    expect(cooledFlue).toBeLessThan(40);
  });
});

describe("Boiler: Steady State at 65% Firing", () => {
  test("supply temperature regulates to the 80°C setpoint (±2 K)", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 600);
    const supply = collect(scheduler, graph, id, "supply_temperature", 200);
    const med = median(supply);
    expect(med).toBeGreaterThan(78);
    expect(med).toBeLessThan(82);
  });

  test("return temperature stays below supply under load", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 800);
    const supply = collect(scheduler, graph, id, "supply_temperature", 200);
    const ret = collect(scheduler, graph, id, "return_temperature", 200);
    const supplyMed = median(supply);
    const returnMed = median(ret);
    expect(returnMed).toBeGreaterThan(50);
    expect(returnMed).toBeLessThan(supplyMed - 2);
  });

  test("fuel flow proportional to firing rate", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 200);
    const fuel = collect(scheduler, graph, id, "fuel_flow", 200);
    const med = median(fuel);
    // 500 kW x 0.65 / (0.92 x 10 kWh/m3) = 35.3 m3/h
    expect(med).toBeGreaterThan(34);
    expect(med).toBeLessThan(36.5);
  });

  test("fuel flow carries the rated heat: output / efficiency / heating value, totalizer included", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack(SEED, 1, {
      rated_output_kw: 200,
      efficiency: 0.9,
    });
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 100);
    runTicks(scheduler, 300);
    expect(median(collect(scheduler, graph, id, "fuel_flow", 100))).toBeCloseTo(22.2, 0);
    const before = getProcessVal(graph, id, "fuel_consumed_total");
    runTicks(scheduler, 360);
    const burned = getProcessVal(graph, id, "fuel_consumed_total") - before;
    expect(burned).toBeGreaterThan(22.2 * 0.1 * 0.97);
    expect(burned).toBeLessThan(22.2 * 0.1 * 1.03);
    setBoilerFiring(runtime, id, 20);
    runTicks(scheduler, 300);
    expect(median(collect(scheduler, graph, id, "fuel_flow", 100))).toBeCloseTo(4.4, 0);
    scheduler.stop();
  });

  test("the widest allowed boiler (5,000 kW, 0.5 efficiency, 8 kWh/m3) reports its 1,250 m3/h unclipped", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack(SEED, 1, {
      rated_output_kw: 5000,
      efficiency: 0.5,
      fuel_heating_value_kwh_m3: 8,
    });
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 100);
    runTicks(scheduler, 300);
    const flow = median(collect(scheduler, graph, id, "fuel_flow", 100));
    expect(flow).toBeGreaterThan(1200);
    expect(flow).toBeLessThan(1300);
    scheduler.stop();
  });

  test("the fuel totalizer keeps counting past the old 1,000,000 m3 cap", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack(SEED, 1000, {
      rated_output_kw: 5000,
      efficiency: 0.5,
      fuel_heating_value_kwh_m3: 8,
    });
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 100);
    // 1,250 m3/h for 3,600,000 simulated seconds (3,600 ticks of 1,000 s) burns 1.25 million m3
    runTicks(scheduler, 3600);
    const total = getProcessVal(graph, id, "fuel_consumed_total");
    expect(total).toBeGreaterThan(1_100_000);
    runTicks(scheduler, 360);
    expect(getProcessVal(graph, id, "fuel_consumed_total")).toBeGreaterThan(total + 100_000);
    scheduler.stop();
  });

  test("flue gas temperature in realistic range", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 200);
    const flue = collect(scheduler, graph, id, "flue_gas_temperature", 200);
    const med = median(flue);
    expect(med).toBeGreaterThan(200);
    expect(med).toBeLessThan(300);
  });

  test("CO emission in realistic range for gas boiler", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 200);
    const co = collect(scheduler, graph, id, "co_emission", 200);
    const med = median(co);
    expect(med).toBeGreaterThan(20);
    expect(med).toBeLessThan(50);
  });
});

describe("Boiler: Fuel and CO Scale with Firing Rate", () => {
  async function steadyFuelAndCO(firing: number): Promise<{ fuel: number; co: number }> {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, firing);
    runTicks(scheduler, 300);
    const fuel = median(collect(scheduler, graph, id, "fuel_flow", 200));
    const co = median(collect(scheduler, graph, id, "co_emission", 200));
    scheduler.stop();
    return { fuel, co };
  }

  test("fuel flow scales proportionally with firing rate", async () => {
    const [at10, at30, at65] = await Promise.all([
      steadyFuelAndCO(10),
      steadyFuelAndCO(30),
      steadyFuelAndCO(65),
    ]);

    const ratio10to65 = at10.fuel / at65.fuel;
    const ratio30to65 = at30.fuel / at65.fuel;
    expect(ratio10to65).toBeGreaterThan(0.08);
    expect(ratio10to65).toBeLessThan(0.25);
    expect(ratio30to65).toBeGreaterThan(0.35);
    expect(ratio30to65).toBeLessThan(0.6);
  });

  test("CO scales with firing rate (bias is a floor, not a dominant term)", async () => {
    const [at10, _at30, at65] = await Promise.all([
      steadyFuelAndCO(10),
      steadyFuelAndCO(30),
      steadyFuelAndCO(65),
    ]);

    const ratio10to65 = at10.co / at65.co;
    expect(ratio10to65).toBeGreaterThan(0.3);
    expect(ratio10to65).toBeLessThan(0.8);
  });
});

describe("Boiler: Transport Delay", () => {
  test("return temperature stays much lower than supply early, then recovers later", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 200);
    setBoilerFiring(runtime, id, 65);

    runTicks(scheduler, 60);
    const supplyEarly = getVal(graph, id, "supply_temperature");
    const returnEarly = getVal(graph, id, "return_temperature");
    const earlyGap = supplyEarly - returnEarly;
    const earlyRecoveryRatio = returnEarly / supplyEarly;

    expect(supplyEarly).toBeGreaterThan(35);
    expect(earlyGap).toBeGreaterThan(15);

    runTicks(scheduler, 180);
    const supplyLate = getVal(graph, id, "supply_temperature");
    const returnLate = getVal(graph, id, "return_temperature");
    const lateGap = supplyLate - returnLate;
    const lateRecoveryRatio = returnLate / supplyLate;

    expect(returnLate).toBeGreaterThan(returnEarly + 10);
    expect(lateRecoveryRatio).toBeGreaterThan(earlyRecoveryRatio);
    expect(lateGap).toBeGreaterThan(5);
  });
});

describe("Boiler: Observation Effects", () => {
  test("supply temperature noise σ < 0.5°C", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 600);
    const supply = collect(scheduler, graph, id, "supply_temperature", 500);
    const noise = std(supply);
    // eu_range [0,120], strength 0.002 => stddev = 0.24°C
    expect(noise).toBeLessThan(0.5);
  });
});

describe("Boiler: Dynamic Response", () => {
  test("firing rate ramp: reaches 90% of setpoint within 15 ticks", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 10);
    setBoilerFiring(runtime, id, 65);

    const rates: number[] = [];
    for (let i = 0; i < 20; i++) {
      scheduler.tick();
      rates.push(getVal(graph, id, "firing_rate"));
    }
    // slew rate_up=5 %/s => 65/5 = 13 ticks to reach 65%
    const reached90 = rates.findIndex((r) => r >= 58.5);
    expect(reached90).toBeGreaterThanOrEqual(0);
    expect(reached90).toBeLessThan(15);
  });

  test("process-layer supply step rises monotonically and does not overshoot", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 320);

    setBoilerFiring(runtime, id, 65);
    const trajectory: number[] = [];
    for (let i = 0; i < 260; i++) {
      scheduler.tick();
      trajectory.push(getProcessVal(graph, id, "supply_temperature"));
    }

    const tempAt30 = trajectory[29];
    const tempAt120 = trajectory[119];
    const tempAt240 = trajectory[239];
    if (tempAt30 === undefined || tempAt120 === undefined || tempAt240 === undefined) {
      throw new Error("Missing expected supply-temperature samples.");
    }

    const monotonicTolerance = 0.05;
    for (let i = 1; i < trajectory.length; i++) {
      const previous = trajectory[i - 1];
      const current = trajectory[i];
      if (previous === undefined || current === undefined) {
        throw new Error("Missing expected supply-temperature trajectory samples.");
      }
      expect(current).toBeGreaterThanOrEqual(previous - monotonicTolerance);
    }

    expect(tempAt30).toBeGreaterThan(30);
    expect(tempAt120).toBeGreaterThan(50);
    expect(tempAt240).toBeGreaterThan(60);

    const stableTail = median(trajectory.slice(-10));
    expect(Math.max(...trajectory)).toBeLessThan(stableTail + 1);
  });

  test("supply holds the setpoint across firing rates instead of following firing", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    setBoilerFiring(runtime, id, 35);
    runTicks(scheduler, 600);
    const supplyLow = median(collect(scheduler, graph, id, "supply_temperature", 100));

    setBoilerFiring(runtime, id, 80);
    runTicks(scheduler, 600);
    const supplyHigh = median(collect(scheduler, graph, id, "supply_temperature", 100));

    expect(Math.abs(supplyLow - 80)).toBeLessThan(2);
    expect(Math.abs(supplyHigh - 80)).toBeLessThan(2);
  });

  test.each([80, 90])(
    "supply tracks a %d°C setpoint within ±2 K while firing",
    async (setpoint) => {
      const { graph, runtime, scheduler } = await createBoilerStack(SEED, 1, {
        supply_temp_setpoint_c: setpoint,
      });
      const id = getAssetId(graph);
      setBoilerFiring(runtime, id, 65);
      runTicks(scheduler, 900);
      const supply = collect(scheduler, graph, id, "supply_temperature", 300);
      expect(Math.abs(median(supply) - setpoint)).toBeLessThan(2);
      expect(Math.min(...supply)).toBeGreaterThan(setpoint - 3);
      expect(Math.max(...supply)).toBeLessThan(setpoint + 3);
    },
  );

  test("supply cools toward ambient when firing drops to zero", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 600);
    setBoilerFiring(runtime, id, 0);
    runTicks(scheduler, 600);
    expect(getVal(graph, id, "supply_temperature")).toBeLessThan(25);
  });
});

describe("Boiler: min_firing_pct base load", () => {
  async function stateAt2300(overrides?: Record<string, number>): Promise<{
    supply: number;
    firing: number;
  }> {
    const { graph, scheduler } = await createBoilerStack(SEED, 60, overrides);
    const id = getAssetId(graph);
    runTicks(scheduler, 23 * 60);
    return {
      supply: getVal(graph, id, "supply_temperature"),
      firing: getVal(graph, id, "firing_rate"),
    };
  }

  test("default (0) keeps the night setback: firing off and supply falls toward ambient", async () => {
    const night = await stateAt2300();
    expect(night.firing).toBeLessThan(5);
    expect(night.supply).toBeLessThan(30);
  });

  test("min_firing_pct 40 keeps firing >= 40% and supply near the setpoint overnight", async () => {
    const night = await stateAt2300({ min_firing_pct: 40 });
    expect(night.firing).toBeGreaterThanOrEqual(39);
    expect(night.firing).toBeLessThan(55);
    expect(Math.abs(night.supply - 80)).toBeLessThan(3);
  });
});

describe("Boiler: Fault Signatures", () => {
  test("scale_buildup: supply drops, fuel rises", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 600);

    const supplyBefore = collect(scheduler, graph, id, "supply_temperature", 200);
    const fuelBefore = collect(scheduler, graph, id, "fuel_flow", 200);

    const node = graph.getNode(id);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected node");
    const model = runtime.getModel("hot-water-boiler");
    expect(model).toBeDefined();
    if (!model) throw new Error("expected model");
    const fault = model.faults?.find((f) => f.name === "scale_buildup");
    expect(fault).toBeDefined();
    if (!fault) throw new Error("expected scale_buildup fault");
    faultEngine.triggerFault(node, fault, bus);

    const supplyDuring = collect(scheduler, graph, id, "supply_temperature", 200);
    const fuelDuring = collect(scheduler, graph, id, "fuel_flow", 200);

    // Supply drops (multiplier 0.93 → 7% reduction)
    expect(median(supplyDuring)).toBeLessThan(median(supplyBefore));
    // Fuel rises (multiplier 1.08 → 8% increase)
    expect(median(fuelDuring)).toBeGreaterThan(median(fuelBefore) * 1.03);
  });

  test("circulation_pump_failure stops circulation, lowers pressure, and widens delta-T", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createBoilerStack();
    const id = getAssetId(graph);
    setBoilerFiring(runtime, id, 65);
    runTicks(scheduler, 700);

    const returnBefore = collect(scheduler, graph, id, "return_temperature", 120);
    const supplyBefore = collect(scheduler, graph, id, "supply_temperature", 120);
    const pressureBefore = collect(scheduler, graph, id, "system_pressure", 120);
    const pumpBefore = collect(scheduler, graph, id, "circulation_pump_tag", 60);

    const node = graph.getNode(id);
    if (!node) throw new Error("expected node");
    const model = runtime.getModel("hot-water-boiler");
    if (!model) throw new Error("expected model");
    const fault = model.faults?.find((f) => f.name === "circulation_pump_failure");
    if (!fault) throw new Error("expected circulation_pump_failure fault");
    faultEngine.triggerFault(node, fault, bus);

    const pumpDuring: number[] = [];
    const pressureDuring: number[] = [];
    const returnDuring: number[] = [];
    const supplyDuring: number[] = [];
    for (let i = 0; i < 120; i++) {
      scheduler.tick();
      const pump = getVal(graph, id, "circulation_pump_tag");
      const pressure = getVal(graph, id, "system_pressure");
      const returnTemp = getVal(graph, id, "return_temperature");
      const supply = getVal(graph, id, "supply_temperature");
      if (i < 60) {
        pumpDuring.push(pump);
      }
      if (i < 40) {
        pressureDuring.push(pressure);
      }
      returnDuring.push(returnTemp);
      supplyDuring.push(supply);
    }

    const deltaBefore = median(supplyBefore) - median(returnBefore);
    const deltaDuring = median(supplyDuring) - median(returnDuring);

    expect(median(pumpBefore)).toBeGreaterThan(0.9);
    expect(median(pumpDuring)).toBeLessThan(0.2);
    expect(median(pressureDuring)).toBeLessThan(median(pressureBefore) - 0.15);
    expect(deltaDuring).toBeGreaterThan(deltaBefore + 4);
  });
});

describe("Boiler: Cross-Member Relationships", () => {
  test("fuel flow correlates with firing rate", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    setBoilerFiring(runtime, id, 35);
    runTicks(scheduler, 300);
    const fuelLow = collect(scheduler, graph, id, "fuel_flow", 100);

    setBoilerFiring(runtime, id, 80);
    runTicks(scheduler, 300);
    const fuelHigh = collect(scheduler, graph, id, "fuel_flow", 100);

    expect(median(fuelHigh)).toBeGreaterThan(median(fuelLow) * 1.3);
  });

  test("flue gas temperature correlates with firing rate", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    setBoilerFiring(runtime, id, 35);
    runTicks(scheduler, 300);
    const flueLow = collect(scheduler, graph, id, "flue_gas_temperature", 100);

    setBoilerFiring(runtime, id, 80);
    runTicks(scheduler, 300);
    const flueHigh = collect(scheduler, graph, id, "flue_gas_temperature", 100);

    expect(median(flueHigh)).toBeGreaterThan(median(flueLow) + 20);
  });

  test("system pressure responds to firing changes", async () => {
    const { graph, runtime, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    setBoilerFiring(runtime, id, 35);
    runTicks(scheduler, 600);
    const pressLow = collect(scheduler, graph, id, "system_pressure", 200);

    setBoilerFiring(runtime, id, 80);
    runTicks(scheduler, 600);
    const pressHigh = collect(scheduler, graph, id, "system_pressure", 200);

    // Higher firing → higher pressure (gain 0.008 per %firing + bias 3.0)
    expect(median(pressHigh)).toBeGreaterThan(median(pressLow));
  });
});

describe("Boiler: Tag Realism", () => {
  test("firing_schedule has per-cycle demand variation (not identical)", async () => {
    const stack = await createBoilerStack(42, 100);
    const id = getAssetId(stack.graph);
    const samePhase: number[] = [];
    // 864 ticks = one complete 86,400 s cycle. Sample at 10,000 s
    // in each of six days: the timetable contribution is identical.
    runTicks(stack.scheduler, 100);
    for (let cycle = 0; cycle < 6; cycle++) {
      if (cycle > 0) runTicks(stack.scheduler, 864);
      samePhase.push(getProcessVal(stack.graph, id, "firing_schedule"));
    }
    expect(Math.max(...samePhase) - Math.min(...samePhase)).toBeGreaterThan(5);
    expect(std(samePhase)).toBeGreaterThan(2);
  });
});

describe("Boiler: Boot at setpoint", () => {
  test("supply boots within 1 K of the 80 degC setpoint and return at setpoint - 4 K", async () => {
    const { graph, scheduler } = await createBoilerStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 300; i++) {
      scheduler.tick();
      const supply = getProcessVal(graph, id, "supply_temperature");
      const returnTemp = getProcessVal(graph, id, "return_temperature");
      expect(Math.abs(supply - 80)).toBeLessThan(1.5);
      expect(Math.abs(returnTemp - 76)).toBeLessThan(1.5);
    }
  });

  test("boot value follows the setpoint parameter (100 degC clean-steam stand-in)", async () => {
    const { graph, scheduler } = await createBoilerStack(SEED, 1, {
      supply_temp_setpoint_c: 100,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    // Supply is clamped at 100 degC; return sits 4 K below the circulated supply
    expect(getProcessVal(graph, id, "supply_temperature")).toBeGreaterThan(98.5);
    expect(getProcessVal(graph, id, "return_temperature")).toBeGreaterThan(94);
  });
});

describe("Boiler: demand_follow replaces the daily schedule", () => {
  test("a lead boiler with no load sits at its minimum firing floor all day", async () => {
    // 100 s per tick crosses the schedule (55, 80, 65, 35, 0 %) in 900 ticks
    const { graph, scheduler } = await createBoilerStack(SEED, 100, {
      demand_follow: 1,
      stage: 0,
      min_firing_pct: 40,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    for (let i = 0; i < 900; i++) {
      scheduler.tick();
      expect(getProcessVal(graph, id, "firing_rate")).toBeGreaterThan(39);
      expect(getProcessVal(graph, id, "firing_rate")).toBeLessThan(41);
    }
  });

  test("a lag boiler with no load beyond the lead stands cold", async () => {
    const { graph, scheduler } = await createBoilerStack(SEED, 100, {
      demand_follow: 1,
      stage: 1,
      min_firing_pct: 40,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    expect(getProcessVal(graph, id, "firing_rate")).toBe(0);
    expect(graph.getNode(id)?.members.get("running")?.value).toBe(false);
    expect(getProcessVal(graph, id, "supply_temperature")).toBeLessThan(40);
  });

  test("return temperature follows the loop_return_temp input instead of supply minus 4 K", async () => {
    const { graph, scheduler } = await createBoilerStack(SEED, 1, {
      demand_follow: 1,
      supply_temp_setpoint_c: 90,
      min_firing_pct: 40,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 1200);

    // unbound loop_return_temp holds its 60 degC default; the default return would be 86 degC
    expect(getProcessVal(graph, id, "return_temperature")).toBeGreaterThan(58);
    expect(getProcessVal(graph, id, "return_temperature")).toBeLessThan(63);
  });
});
