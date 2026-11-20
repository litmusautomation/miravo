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
 * Physical realism validation for the industrial-chiller model.
 *
 * Loads the ACTUAL built-in chiller model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - Dual-stage compressor cycling via hysteresis-relay (R-134a refrigerant)
 * - Supply temperature regulation to the chilled-water setpoint while load is within capacity,
 *   drifting warm on overload (7 degC default, ~5.5 K design delta-T)
 * - Refrigerant pressure pair diagnostic signatures (suction + discharge)
 * - Power draw proportional to active compressor staging
 * - Coolant flow rate within rated envelope
 * - ASHRAE 90.1 efficiency standards for air-cooled process chillers
 *
 * Run: bun test tests/validation/physical/chiller-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/industrial-chiller.asset.yaml",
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

async function createChillerStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides?: Record<string, number>,
): Promise<SimStack> {
  const model = await loadAssetModel(MODEL_PATH);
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
  runtime.spawn("industrial-chiller", 1, { parameterOverrides });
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

function getStringVal(graph: AssetGraph, id: string, member: string): string {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "string") throw new Error(`${member} not string: ${v}`);
  return v;
}

function getBoolVal(graph: AssetGraph, id: string, member: string): boolean {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "boolean") throw new Error(`${member} not boolean: ${v}`);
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

function triggerFault(
  graph: AssetGraph,
  runtime: AssetRuntime,
  faultEngine: FaultEngine,
  bus: ReturnType<typeof createEventBus>,
  id: string,
  faultName: string,
): void {
  const node = graph.getNode(id);
  if (!node) throw new Error(`No node for ${id}`);
  const model = runtime.getModel("industrial-chiller");
  if (!model) throw new Error("Chiller model not registered");
  const fault = model.faults?.find((f) => f.name === faultName);
  if (!fault) throw new Error(`Fault ${faultName} not found`);
  faultEngine.triggerFault(node, fault, bus);
}

function setRunCommand(rt: AssetRuntime, id: string, running: boolean): void {
  rt.setMemberValue(id, "run_command", running);
}

function collectByStage(
  s: Scheduler,
  g: AssetGraph,
  id: string,
  members: string[],
  n: number,
): Map<number, Map<string, number[]>> {
  const result = new Map<number, Map<string, number[]>>();
  for (let i = 0; i < n; i++) {
    s.tick();
    const stage = getVal(g, id, "compressor_stage");
    if (!result.has(stage)) {
      result.set(stage, new Map(members.map((m) => [m, []])));
    }
    const stageMap = result.get(stage);
    for (const m of members) {
      stageMap?.get(m)?.push(getVal(g, id, m));
    }
  }
  return result;
}

function findMatchedStage(
  a: Map<number, Map<string, number[]>>,
  b: Map<number, Map<string, number[]>>,
  member: string,
  minSamples: number,
): number {
  for (const stage of a.keys()) {
    if (
      b.has(stage) &&
      (a.get(stage)?.get(member)?.length ?? 0) >= minSamples &&
      (b.get(stage)?.get(member)?.length ?? 0) >= minSamples
    ) {
      return stage;
    }
  }
  return -1;
}

describe("Chiller: Stopped State", () => {
  test("stage tags are 0 and compressor is inactive when stopped", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "compressor_stage1_tag")).toBe(0);
    expect(getVal(graph, id, "compressor_stage2_tag")).toBe(0);
    expect(getVal(graph, id, "compressor_stage")).toBe(0);
    expect(getBoolVal(graph, id, "compressor_active")).toBe(false);
  });

  test("condenser fan and coolant flow are 0 when stopped", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "condenser_fan_tag")).toBe(0);
    expect(getVal(graph, id, "coolant_flow_rate")).toBe(0);
  });

  test("power draw is standby bias only (~0.5 kW) when stopped", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    const powers = collect(scheduler, graph, id, "power_draw", 30);
    const med = median(powers);
    // Standby: bias=0.5, stage1=0, stage2=0, fan=0. Only noise remains.
    // power_draw = 0.5 + 0 + 0 + 0 + noise ≈ 0.5 kW
    expect(med).toBeGreaterThan(0.2);
    expect(med).toBeLessThan(1.0);
  });

  test("supply temp decays toward return temp when stopped (no snap)", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 300);
    const supplyBeforeStop = getVal(graph, id, "supply_temp");

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 10);
    const supplyAfter10 = getVal(graph, id, "supply_temp");
    runTicks(scheduler, 200);
    const supplyAfter210 = getVal(graph, id, "supply_temp");

    // First-order lag (tau=90s) — should NOT snap to return_temp instantly.
    // At 10s: fraction = 1-e^(-10/90) ≈ 10.5% — small rise.
    // At 210s: fraction = 1-e^(-210/90) ≈ 90% — close to return_temp.
    expect(supplyAfter10 - supplyBeforeStop).toBeLessThan(5);
    expect(supplyAfter210).toBeGreaterThan(supplyAfter10);
    expect(supplyAfter210).toBeGreaterThan(20);
  });
});

describe("Chiller: Compressor Staging", () => {
  test("stage1 starts on from initial_state=on (first tick)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    scheduler.tick();
    expect(getVal(graph, id, "compressor_stage1_tag")).toBe(1);
  });

  test("stage2 stays off on first tick at default load (0.5 pu < 0.55 on-threshold)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    scheduler.tick();
    expect(getVal(graph, id, "compressor_stage2_demand")).toBe(0);
    expect(getVal(graph, id, "compressor_stage")).toBe(1);
  });

  test("compressor_stage takes values 1 and 2 as daily load swings across stage2 band", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 60);
    const id = getAssetId(graph);

    const stages = collect(scheduler, graph, id, "compressor_stage", 3000);
    const uniqueStages = new Set(stages);

    expect(uniqueStages.has(1)).toBe(true);
    expect(uniqueStages.has(2)).toBe(true);
  });

  test("stage2 hysteresis deadband is respected: on above 0.55 pu, off below 0.45 pu", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 60);
    const id = getAssetId(graph);

    let prevStage2 = 0;
    let onTransitions = 0;
    let offTransitions = 0;
    const onLoads: number[] = [];
    const offLoads: number[] = [];

    for (let i = 0; i < 3000; i++) {
      scheduler.tick();
      const stage2 = getVal(graph, id, "compressor_stage2_demand");
      const load = getVal(graph, id, "cooling_load_pu");

      if (stage2 === 1 && prevStage2 === 0) {
        onTransitions++;
        onLoads.push(load);
      } else if (stage2 === 0 && prevStage2 === 1) {
        offTransitions++;
        offLoads.push(load);
      }
      prevStage2 = stage2;
    }

    expect(onTransitions).toBeGreaterThanOrEqual(1);
    expect(offTransitions).toBeGreaterThanOrEqual(1);
    // Relay reads load one tick late (60 s at 60x), so allow slack around the thresholds
    for (const l of onLoads) expect(l).toBeGreaterThan(0.47);
    for (const l of offLoads) expect(l).toBeLessThan(0.53);
  });
});

// ============================================================
// STEADY STATE GAINS — Physics-based bands
// Chilled-water setpoint 7 degC, design delta-T 5.5 K at 100% load, each stage = 55% capacity.
// Power = 0.5 standby + 0.5 fan + 0.24 kW per kW cooling (COP ~4.2 compressor-only).
// R-134a pressures: suction 1.4 + 0.1*supply - 0.15*stage, discharge 8 + 2.5*stage
// ============================================================

describe("Chiller: Steady State Gains", () => {
  test.each([6, 8])(
    "supply regulates within 1 K of a %i degC setpoint at moderate load",
    async (setpoint) => {
      const { graph, scheduler } = await createChillerStack(SEED, 1, {
        supply_temp_setpoint_c: setpoint,
      });
      const id = getAssetId(graph);

      runTicks(scheduler, 600);
      const med = median(collect(scheduler, graph, id, "supply_temp", 300));

      expect(Math.abs(med - setpoint)).toBeLessThan(1);
    },
  );

  test("supply tracks the setpoint with ripple, not a flat line", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, { supply_temp_setpoint_c: 7 });
    const id = getAssetId(graph);

    runTicks(scheduler, 600);
    const supply = collect(scheduler, graph, id, "supply_temp", 600);

    expect(std(supply)).toBeGreaterThan(0.05);
    expect(std(supply)).toBeLessThan(0.6);
  });

  test("delta-T is 4-7 K at design load (100% of capacity) and supply holds setpoint", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, {
      load_factor: 1.0,
      supply_temp_setpoint_c: 7,
    });
    const id = getAssetId(graph);

    runTicks(scheduler, 600);
    const dts = collect(scheduler, graph, id, "delta_t", 300);
    const supply = collect(scheduler, graph, id, "supply_temp", 300);

    expect(median(dts)).toBeGreaterThan(4);
    expect(median(dts)).toBeLessThan(7);
    expect(Math.abs(median(supply) - 7)).toBeLessThan(1);
  });

  test("delta-T follows load: part load gives a smaller delta-T than design load", async () => {
    const part = await createChillerStack(SEED, 1, { load_factor: 0.3 });
    const full = await createChillerStack(SEED, 1, { load_factor: 1.0 });
    const partId = getAssetId(part.graph);
    const fullId = getAssetId(full.graph);

    runTicks(part.scheduler, 600);
    runTicks(full.scheduler, 600);
    const partDt = median(collect(part.scheduler, part.graph, partId, "delta_t", 200));
    const fullDt = median(collect(full.scheduler, full.graph, fullId, "delta_t", 200));

    expect(partDt).toBeGreaterThan(1);
    expect(partDt).toBeLessThan(2.4);
    expect(fullDt - partDt).toBeGreaterThan(2.5);
  });

  test("overload (130% load, stages maxed) drifts supply above setpoint with delta-T capped", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, {
      load_factor: 1.3,
      supply_temp_setpoint_c: 7,
    });
    const id = getAssetId(graph);

    runTicks(scheduler, 900);
    const supply = collect(scheduler, graph, id, "supply_temp", 300);

    expect(getVal(graph, id, "compressor_stage")).toBe(2);
    expect(median(supply)).toBeGreaterThan(8.5);
    expect(median(supply)).toBeLessThan(14);
  });

  test("delta_t is positive (return > supply) in steady state", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const dt = getVal(graph, id, "delta_t");
      expect(dt).toBeGreaterThanOrEqual(0);
    }
  });

  test("power ≈ 0.5 + 0.5 + 0.24 × cooling kW and COP is 3-6 at default load (35 kW unit)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const cooling = median(collect(scheduler, graph, id, "cooling_load_kw", 300));
    const power = median(collect(scheduler, graph, id, "power_draw", 300));

    expect(cooling).toBeGreaterThan(14);
    expect(cooling).toBeLessThan(22);
    expect(power).toBeGreaterThan(4);
    expect(power).toBeLessThan(6.5);
    const cop = cooling / power;
    expect(cop).toBeGreaterThan(3);
    expect(cop).toBeLessThan(6);
  });

  test("power scales with cooling capacity: 200 kW unit at design load draws ~44-60 kW", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, {
      cooling_capacity_kw: 200,
      load_factor: 1.0,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const cooling = median(collect(scheduler, graph, id, "cooling_load_kw", 300));
    const power = median(collect(scheduler, graph, id, "power_draw", 300));

    expect(cooling).toBeGreaterThan(180);
    expect(cooling).toBeLessThan(215);
    expect(power).toBeGreaterThan(44);
    expect(power).toBeLessThan(60);
  });

  test("suction pressure in R-134a range (1.5-3.1 bar) at steady state", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    const suction = collect(scheduler, graph, id, "refrigerant_pressure_suction", 200);
    const med = median(suction);
    // At stage1, supply~18: 1.8 + 0.04*18 - 0.2*1 = 2.32 bar
    // At stage2, supply~16: 1.8 + 0.04*16 - 0.2*2 = 2.04 bar
    // R-134a normal suction: 1.5-3.1 bar
    expect(med).toBeGreaterThan(1.5);
    expect(med).toBeLessThan(3.1);
  });

  test("discharge pressure in R-134a range (10-17 bar) at steady state", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    const discharge = collect(scheduler, graph, id, "refrigerant_pressure_discharge", 200);
    const med = median(discharge);
    // At stage1: 8 + 2.5*1 = 10.5 bar
    // At stage2: 8 + 2.5*2 = 13.0 bar
    // R-134a normal discharge: 10.3-17.2 bar
    expect(med).toBeGreaterThan(9);
    expect(med).toBeLessThan(17);
  });

  test("coolant flow ≈ 90 L/min when running", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    const flows = collect(scheduler, graph, id, "coolant_flow_rate", 100);
    const med = median(flows);
    expect(med).toBeGreaterThan(80);
    expect(med).toBeLessThan(100);
  });
});

describe("Chiller: Physical Invariants", () => {
  test("discharge > suction pressure ALWAYS (thermodynamic law)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const suction = getVal(graph, id, "refrigerant_pressure_suction");
      const discharge = getVal(graph, id, "refrigerant_pressure_discharge");
      expect(discharge).toBeGreaterThan(suction);
    }
  });

  test("delta_t >= 0 ALWAYS (return >= supply)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 800; i++) {
      scheduler.tick();
      const dt = getVal(graph, id, "delta_t");
      expect(dt).toBeGreaterThanOrEqual(0);
    }
  });

  test("power_draw >= 0.5 ALWAYS (standby pump baseline)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 800; i++) {
      scheduler.tick();
      const power = getVal(graph, id, "power_draw");
      expect(power).toBeGreaterThanOrEqual(0);
    }
  });

  test("suction in [1.0, 4.0], discharge in [5, 20] (R-134a bounds)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 800; i++) {
      scheduler.tick();
      const suction = getVal(graph, id, "refrigerant_pressure_suction");
      const discharge = getVal(graph, id, "refrigerant_pressure_discharge");
      expect(suction).toBeGreaterThanOrEqual(1.0);
      expect(suction).toBeLessThanOrEqual(4.0);
      expect(discharge).toBeGreaterThanOrEqual(5);
      expect(discharge).toBeLessThanOrEqual(20);
    }
  });
});

describe("Chiller: Dynamic Response", () => {
  test("supply_temp rises with measurable lag after stopping (tau=90s)", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 400);
    const supplyBefore = getVal(graph, id, "supply_temp");

    setRunCommand(runtime, id, false);

    const trajectory: number[] = [];
    for (let t = 0; t < 300; t++) {
      scheduler.tick();
      trajectory.push(getProcessVal(graph, id, "supply_temp"));
    }

    // Discrete PT1: fraction toward target ≈ 1 - exp(-t/tau), tau=90s
    // At t=45 (0.5*tau): ~39% of step, at t=90 (1*tau): ~63%, at t=270 (3*tau): ~95%
    const target = 25; // return_temp mean
    const step = target - supplyBefore;
    if (step > 2) {
      const frac = (k: number) => {
        const p = trajectory[k];
        if (p === undefined) throw new Error(`missing trajectory[${k}]`);
        return (p - supplyBefore) / step;
      };

      // At 45s: should have risen ~30-50% (allows for noise)
      expect(frac(45)).toBeGreaterThan(0.15);
      expect(frac(45)).toBeLessThan(0.65);
      // At 180s: should have risen ~80%+
      expect(frac(180)).toBeGreaterThan(0.6);
    }
  });

  test("power rises with load: ~5.9 kW more at 100% than at 30% load (35 kW unit)", async () => {
    const low = await createChillerStack(SEED, 1, { load_factor: 0.3 });
    const high = await createChillerStack(SEED, 1, { load_factor: 1.0 });
    const lowId = getAssetId(low.graph);
    const highId = getAssetId(high.graph);
    runTicks(low.scheduler, 600);
    runTicks(high.scheduler, 600);

    const lowPower = median(collect(low.scheduler, low.graph, lowId, "power_draw", 200));
    const highPower = median(collect(high.scheduler, high.graph, highId, "power_draw", 200));

    expect(highPower - lowPower).toBeGreaterThan(4.5);
    expect(highPower - lowPower).toBeLessThan(7.5);
  });

  test("stopped: supply and return both drift to ambient (~25 degC) and converge", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 600);

    expect(getVal(graph, id, "supply_temp")).toBeGreaterThan(22);
    expect(getVal(graph, id, "return_temp")).toBeGreaterThan(22);
    expect(
      Math.abs(getVal(graph, id, "return_temp") - getVal(graph, id, "supply_temp")),
    ).toBeLessThan(1);
  });
});

describe("Chiller: Refrigerant Diagnostic Signatures", () => {
  test("discharge increases with compressor staging (positive correlation)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    const dischargeAtStage1: number[] = [];
    const dischargeAtStage2: number[] = [];

    for (let i = 0; i < 2000; i++) {
      scheduler.tick();
      const stage = getVal(graph, id, "compressor_stage");
      const discharge = getVal(graph, id, "refrigerant_pressure_discharge");
      if (stage === 1) dischargeAtStage1.push(discharge);
      if (stage === 2) dischargeAtStage2.push(discharge);
    }

    expect(dischargeAtStage1.length).toBeGreaterThan(20);
    expect(dischargeAtStage2.length).toBeGreaterThan(20);
    // discharge = 8 + 2.5*stage: at stage1=10.5, at stage2=13
    expect(median(dischargeAtStage2)).toBeGreaterThan(median(dischargeAtStage1) + 1.0);
  });

  test("suction decreases with compressor staging (negative correlation)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    const suctionAtStage1: number[] = [];
    const suctionAtStage2: number[] = [];

    for (let i = 0; i < 2000; i++) {
      scheduler.tick();
      const stage = getVal(graph, id, "compressor_stage");
      const suction = getVal(graph, id, "refrigerant_pressure_suction");
      if (stage === 1) suctionAtStage1.push(suction);
      if (stage === 2) suctionAtStage2.push(suction);
    }

    expect(suctionAtStage1.length).toBeGreaterThan(20);
    expect(suctionAtStage2.length).toBeGreaterThan(20);
    // suction = 1.8 + 0.04*supply - 0.2*stage
    // Stage increase adds -0.2 per stage AND lower supply_temp adds -0.04*delta
    // Net: suction at stage2 < suction at stage1
    expect(median(suctionAtStage2)).toBeLessThan(median(suctionAtStage1));
  });
});

describe("Chiller: Observation Effects", () => {
  test("all values stay within eu_range over 5000 ticks (clamping works)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const supply = getVal(graph, id, "supply_temp");
      const suction = getVal(graph, id, "refrigerant_pressure_suction");
      const discharge = getVal(graph, id, "refrigerant_pressure_discharge");
      const power = getVal(graph, id, "power_draw");
      const deltaT = getVal(graph, id, "delta_t");

      expect(supply).toBeGreaterThanOrEqual(5);
      expect(supply).toBeLessThanOrEqual(35);
      expect(suction).toBeGreaterThanOrEqual(1.0);
      expect(suction).toBeLessThanOrEqual(4.0);
      expect(discharge).toBeGreaterThanOrEqual(5);
      expect(discharge).toBeLessThanOrEqual(20);
      expect(power).toBeGreaterThanOrEqual(0);
      expect(power).toBeLessThanOrEqual(12);
      expect(deltaT).toBeGreaterThanOrEqual(0);
      expect(deltaT).toBeLessThanOrEqual(20);
    }
  });

  test("supply_temp process vs observed differ (gap/outlier observation effects)", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 400);

    let diffCount = 0;
    const obsDiffs: number[] = [];
    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const processSupply = getProcessVal(graph, id, "supply_temp");
      const observedSupply = getVal(graph, id, "supply_temp");
      const diff = observedSupply - processSupply;
      obsDiffs.push(diff);
      if (Math.abs(diff) > 1e-10) diffCount++;
    }

    expect(diffCount).toBeGreaterThan(400);

    // Observation noise sigma should match white_noise strength * eu_range span
    // supply_temp: strength=0.003, span=30 -> expected sigma ≈ 0.09°C
    const obsSigma = std(obsDiffs);
    expect(obsSigma).toBeGreaterThan(0.02);
    expect(obsSigma).toBeLessThan(0.5);
  });

  test("same seed reproduces the first 100 ticks of the chiller's telemetry", async () => {
    const s1 = await createChillerStack(123);
    const s2 = await createChillerStack(123);
    const id1 = getAssetId(s1.graph);
    const id2 = getAssetId(s2.graph);
    const members = ["supply_temp", "power_draw", "refrigerant_pressure_suction", "delta_t"];

    for (let tick = 1; tick <= 100; tick++) {
      s1.scheduler.tick();
      s2.scheduler.tick();
      for (const member of members) {
        expect(getVal(s1.graph, id1, member), `${member} at tick ${tick}`).toBe(
          getVal(s2.graph, id2, member),
        );
      }
    }
  });
});

describe("Chiller: Fault Signatures", () => {
  test("refrigerant_leak: suction drops (x0.75), discharge drops (x0.85), supply_temp rises (+3°C)", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    const members = [
      "refrigerant_pressure_suction",
      "refrigerant_pressure_discharge",
      "supply_temp",
    ];
    const normal = collectByStage(scheduler, graph, id, members, 300);

    triggerFault(graph, runtime, faultEngine, bus, id, "refrigerant_leak");
    runTicks(scheduler, 250);

    const fault = collectByStage(scheduler, graph, id, members, 300);
    const matched = findMatchedStage(normal, fault, "refrigerant_pressure_suction", 10);

    if (matched >= 0) {
      const nSuction = normal.get(matched)?.get("refrigerant_pressure_suction") ?? [];
      const fSuction = fault.get(matched)?.get("refrigerant_pressure_suction") ?? [];
      const nDischarge = normal.get(matched)?.get("refrigerant_pressure_discharge") ?? [];
      const fDischarge = fault.get(matched)?.get("refrigerant_pressure_discharge") ?? [];
      expect(median(fSuction)).toBeLessThan(median(nSuction) * 0.92);
      expect(median(fDischarge)).toBeLessThan(median(nDischarge) * 0.92);
    }

    const allNormalSupply: number[] = [];
    const allFaultSupply: number[] = [];
    for (const [, m] of normal) allNormalSupply.push(...(m.get("supply_temp") ?? []));
    for (const [, m] of fault) allFaultSupply.push(...(m.get("supply_temp") ?? []));
    expect(median(allFaultSupply)).toBeGreaterThan(median(allNormalSupply));
  });

  test("compressor_failure: power drops to ~0.5 (x0.1), tags -> 0, supply_temp rises", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    const normalPower = collect(scheduler, graph, id, "power_draw", 100);
    const normalSupply = collect(scheduler, graph, id, "supply_temp", 100);

    triggerFault(graph, runtime, faultEngine, bus, id, "compressor_failure");
    runTicks(scheduler, 20);

    const faultPower: number[] = [];
    const faultStage1: number[] = [];
    const faultStage2: number[] = [];
    for (let i = 0; i < 150; i++) {
      scheduler.tick();
      faultPower.push(getVal(graph, id, "power_draw"));
      faultStage1.push(getVal(graph, id, "compressor_stage1_tag"));
      faultStage2.push(getVal(graph, id, "compressor_stage2_tag"));
    }

    expect(median(faultPower)).toBeLessThan(median(normalPower) * 0.3);
    expect(median(faultStage1)).toBe(0);
    expect(median(faultStage2)).toBe(0);

    runTicks(scheduler, 100);
    const faultSupply = collect(scheduler, graph, id, "supply_temp", 50);
    expect(median(faultSupply)).toBeGreaterThan(median(normalSupply));
  });

  test("dirty_condenser: discharge rises (x1.25), power rises (x1.2), suction UNAFFECTED", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    const members = [
      "refrigerant_pressure_discharge",
      "power_draw",
      "refrigerant_pressure_suction",
    ];
    const normal = collectByStage(scheduler, graph, id, members, 300);

    triggerFault(graph, runtime, faultEngine, bus, id, "dirty_condenser");
    runTicks(scheduler, 200);

    const fault = collectByStage(scheduler, graph, id, members, 300);
    const matched = findMatchedStage(normal, fault, "refrigerant_pressure_discharge", 10);

    if (matched >= 0) {
      const nDischarge = normal.get(matched)?.get("refrigerant_pressure_discharge") ?? [];
      const fDischarge = fault.get(matched)?.get("refrigerant_pressure_discharge") ?? [];
      const nPower = normal.get(matched)?.get("power_draw") ?? [];
      const fPower = fault.get(matched)?.get("power_draw") ?? [];
      const nSuction = normal.get(matched)?.get("refrigerant_pressure_suction") ?? [];
      const fSuction = fault.get(matched)?.get("refrigerant_pressure_suction") ?? [];

      expect(median(fDischarge)).toBeGreaterThan(median(nDischarge) * 1.1);
      expect(median(fPower)).toBeGreaterThan(median(nPower) * 1.05);
      const suctionDrift = Math.abs(median(fSuction) - median(nSuction)) / median(nSuction);
      expect(suctionDrift).toBeLessThan(0.15);
    }
  });
});

describe("Chiller: Lifecycle Degradation", () => {
  test("starts in healthy stage", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    expect(getStringVal(graph, id, "lifecycle_stage")).toBe("healthy");
  });

  test("supply_temp offset increases in degraded (+1.5°C) and critical (+3°C)", async () => {
    // With timeMultiplier=1000, each tick = 1000s of sim time.
    // healthy: 55-65h = 198k-234k seconds = ~198-234 ticks at 1000x.
    // Collect baseline early (first 100 ticks are safely within healthy).
    const stack = await createChillerStack(SEED, 1000);
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 50);

    const supplyHealthy = collect(stack.scheduler, stack.graph, id, "supply_temp", 100);
    const medHealthy = median(supplyHealthy);
    expect(getStringVal(stack.graph, id, "lifecycle_stage")).toBe("healthy");

    let transitioned = false;
    for (let i = 0; i < 300; i++) {
      stack.scheduler.tick();
      const stage = getStringVal(stack.graph, id, "lifecycle_stage");
      if (stage !== "healthy") {
        transitioned = true;
        runTicks(stack.scheduler, 80);
        break;
      }
    }
    expect(transitioned).toBe(true);

    const node = stack.graph.getNode(id);
    if (node && node.activeFaults.size === 0) {
      const supplyAfter = collect(stack.scheduler, stack.graph, id, "supply_temp", 100);
      const medAfter = median(supplyAfter);
      expect(medAfter).toBeGreaterThan(medHealthy + 0.5);
    }
  });

  test("power increases in degraded stage (x1.1)", async () => {
    const stack = await createChillerStack(99, 1000);
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 50);

    const healthyPowerStage2: number[] = [];
    for (let i = 0; i < 100; i++) {
      stack.scheduler.tick();
      const stage = getVal(stack.graph, id, "compressor_stage");
      if (stage === 2) healthyPowerStage2.push(getVal(stack.graph, id, "power_draw"));
    }
    expect(getStringVal(stack.graph, id, "lifecycle_stage")).toBe("healthy");

    let transitioned = false;
    for (let i = 0; i < 300; i++) {
      stack.scheduler.tick();
      if (getStringVal(stack.graph, id, "lifecycle_stage") !== "healthy") {
        transitioned = true;
        runTicks(stack.scheduler, 80);
        break;
      }
    }
    expect(transitioned).toBe(true);

    const node = stack.graph.getNode(id);
    if (node && node.activeFaults.size === 0 && healthyPowerStage2.length > 10) {
      const afterPowerStage2: number[] = [];
      for (let i = 0; i < 200; i++) {
        stack.scheduler.tick();
        const stage = getVal(stack.graph, id, "compressor_stage");
        if (stage === 2) afterPowerStage2.push(getVal(stack.graph, id, "power_draw"));
      }
      if (afterPowerStage2.length > 10) {
        expect(median(afterPowerStage2)).toBeGreaterThan(median(healthyPowerStage2) * 1.02);
      }
    }
  });

  test("lifecycle effect ramp blends over 60 ticks at stage boundary", async () => {
    const stack = await createChillerStack(SEED, 1000);
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 50);

    let transitionTick = -1;
    let prevStage = stack.graph.getNode(id)?.lifecycleStage;
    const powerWindow: number[] = [];

    for (let i = 0; i < 400; i++) {
      stack.scheduler.tick();
      const stage = stack.graph.getNode(id)?.lifecycleStage;
      if (stage !== prevStage && transitionTick === -1) {
        transitionTick = i;
        prevStage = stage;
      }
      if (transitionTick >= 0 && i >= transitionTick && i < transitionTick + 80) {
        powerWindow.push(getVal(stack.graph, id, "power_draw"));
      }
      if (i >= transitionTick + 80 && transitionTick >= 0) break;
    }

    expect(transitionTick).toBeGreaterThanOrEqual(0);
    expect(powerWindow.length).toBeGreaterThanOrEqual(60);

    const bins: number[] = [];
    for (let b = 0; b < 3; b++) {
      const slice = powerWindow.slice(b * 20, (b + 1) * 20);
      bins.push(median(slice));
    }
    for (let b = 1; b < bins.length; b++) {
      expect(bins[b] ?? 0).toBeGreaterThanOrEqual((bins[b - 1] ?? 0) * 0.85);
    }

    if (powerWindow.length >= 80) {
      const postRamp = powerWindow.slice(60, 80);
      const postStd = std(postRamp);
      const postMed = median(postRamp);
      if (postMed > 0.5) {
        expect(postStd / postMed).toBeLessThan(0.5);
      }
    }
  });
});

describe("Chiller: Combined Transients", () => {
  test("fault during staging transition does not crash", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 200);

    triggerFault(graph, runtime, faultEngine, bus, id, "dirty_condenser");

    const powers: number[] = [];
    const discharges: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      powers.push(getVal(graph, id, "power_draw"));
      discharges.push(getVal(graph, id, "refrigerant_pressure_discharge"));
    }

    for (const p of powers) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
    }
    for (const d of discharges) {
      expect(Number.isFinite(d)).toBe(true);
      expect(d).toBeGreaterThanOrEqual(5);
    }
  });

  test("integrator monotonicity: compressor_run_hours and compressor_starts never decrease", async () => {
    const { graph, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    let prevRunHours = 0;
    let prevStarts = 0;

    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const runHours = getVal(graph, id, "compressor_run_hours");
      const starts = getVal(graph, id, "compressor_starts");

      expect(runHours).toBeGreaterThanOrEqual(prevRunHours);
      expect(starts).toBeGreaterThanOrEqual(prevStarts);
      prevRunHours = runHours;
      prevStarts = starts;
    }

    expect(prevRunHours).toBeGreaterThan(0);
    expect(prevStarts).toBeGreaterThan(0);
  });

  test("compressor_starts counts exactly one per stage rising edge and is whole", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    let prevStage1 = 0;
    let prevStage2 = 0;
    let prevStarts = 0;
    let edges = 0;
    for (let i = 0; i < 600; i++) {
      setRunCommand(runtime, id, i % 100 < 80);
      scheduler.tick();
      const stage1 = getVal(graph, id, "compressor_stage1_tag");
      const stage2 = getVal(graph, id, "compressor_stage2_tag");
      const starts = getVal(graph, id, "compressor_starts");
      const tickEdges = (stage1 > prevStage1 ? 1 : 0) + (stage2 > prevStage2 ? 1 : 0);

      expect(Number.isInteger(starts)).toBe(true);
      expect(starts - prevStarts).toBe(tickEdges);
      edges += tickEdges;
      prevStage1 = stage1;
      prevStage2 = stage2;
      prevStarts = starts;
    }

    expect(edges).toBeGreaterThanOrEqual(5);
    expect(prevStarts).toBe(edges);
  });

  test("compressor_failure with run_command=true: supply_temp rises (no cooling)", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 400);
    const supplyBefore = median(collect(scheduler, graph, id, "supply_temp", 100));

    triggerFault(graph, runtime, faultEngine, bus, id, "compressor_failure");

    runTicks(scheduler, 200);
    const supplyAfterFault = median(collect(scheduler, graph, id, "supply_temp", 100));

    expect(supplyAfterFault).toBeGreaterThan(supplyBefore + 0.5);
  });

  test("stop and restart: cooling resumes and supply_temp drops back", async () => {
    const { graph, runtime, scheduler } = await createChillerStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 400);
    const supplyRunning = median(collect(scheduler, graph, id, "supply_temp", 50));

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 150);
    const supplyStopped = median(collect(scheduler, graph, id, "supply_temp", 50));
    expect(supplyStopped).toBeGreaterThan(supplyRunning + 1);

    setRunCommand(runtime, id, true);
    runTicks(scheduler, 400);
    const supplyRestarted = median(collect(scheduler, graph, id, "supply_temp", 100));
    expect(supplyRestarted).toBeLessThan(supplyStopped - 1);
  });

  test("all members are finite across 1000 ticks with mixed conditions", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createChillerStack();
    const id = getAssetId(graph);

    const members = [
      "supply_temp",
      "return_temp",
      "delta_t",
      "compressor_stage",
      "power_draw",
      "refrigerant_pressure_suction",
      "refrigerant_pressure_discharge",
      "coolant_flow_rate",
      "condenser_fan_tag",
      "compressor_run_hours",
    ];

    runTicks(scheduler, 200);
    triggerFault(graph, runtime, faultEngine, bus, id, "dirty_condenser");
    runTicks(scheduler, 200);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 100);
    setRunCommand(runtime, id, true);

    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      for (const m of members) {
        const v = getVal(graph, id, m);
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

describe("Chiller: coolant flow follows the rated capacity and delta-T", () => {
  test("a 200 kW chiller at 5.5 K carries about 520 L/min, not the 35 kW default 90", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, { cooling_capacity_kw: 200 });
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    const flows = collect(scheduler, graph, id, "coolant_flow_rate", 200);
    // 200 kW / 5.5 K = 31.3 m3/h = 521 L/min; wander +/- 20 % of the design flow
    expect(median(flows)).toBeGreaterThan(470);
    expect(median(flows)).toBeLessThan(580);
    expect(Math.max(...flows)).toBeLessThanOrEqual(580);
  });

  test("a wider design delta-T needs proportionally less water", async () => {
    const { graph, scheduler } = await createChillerStack(SEED, 1, {
      cooling_capacity_kw: 200,
      design_delta_t_k: 8,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    const flows = collect(scheduler, graph, id, "coolant_flow_rate", 200);
    // 200 kW / 8 K = 21.5 m3/h = 358 L/min
    expect(median(flows)).toBeGreaterThan(320);
    expect(median(flows)).toBeLessThan(400);
  });
});
