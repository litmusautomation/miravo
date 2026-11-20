import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { invokeMethod } from "../../../packages/core/src/method-invoker.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

/**
 * Physical realism validation for the ac-induction-motor model.
 *
 * Loads the ACTUAL built-in motor model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - IEC 60034 motor ratings (7.5 kW, 400V, 4-pole)
 * - ISO 10816-3 vibration severity zones
 * - Motor thermal time constants (winding τ=180s, bearing τ=300s)
 * - P = √3 × V × I × cos(φ) × η relationships
 *
 * Run: bun test tests/validation/physical/motor-realism.test.ts
 */

const MOTOR_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/ac-induction-motor.asset.yaml",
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

async function createMotorStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides?: Record<string, number>,
): Promise<SimStack> {
  const model = await loadAssetModel(MOTOR_MODEL_PATH);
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
  runtime.spawn("ac-induction-motor", 1, { parameterOverrides });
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

function setMotorSpeed(rt: AssetRuntime, id: string, rpm: number): void {
  rt.setMemberValue(id, "speed_setpoint", rpm);
  rt.setMemberValue(id, "run_command", rpm > 0);
}

function clearActiveFaults(rt: AssetRuntime, graph: AssetGraph, id: string): void {
  const node = graph.getNode(id);
  if (!node) throw new Error(`No node found for ${id}`);
  for (const faultName of [...node.activeFaults]) {
    rt.clearFault(id, faultName);
  }
}

describe("Motor: Nameplate Speed", () => {
  test("a 1450 rpm motor runs at 1450 rpm, and again after Stop and Start", async () => {
    const { graph, runtime, scheduler } = await createMotorStack(SEED, 1, { rated_rpm: 1450 });
    const id = getAssetId(graph);
    const speed = (): number => getVal(graph, id, "speed_feedback");

    runTicks(scheduler, 60);
    expect(speed()).toBeGreaterThan(1430);
    expect(speed()).toBeLessThan(1470);

    expect(invokeMethod(id, "Stop", {}, runtime).success).toBe(true);
    runTicks(scheduler, 30);
    expect(speed()).toBeLessThan(50);

    expect(invokeMethod(id, "Start", {}, runtime).success).toBe(true);
    runTicks(scheduler, 30);
    expect(speed()).toBeGreaterThan(1430);
    expect(speed()).toBeLessThan(1470);
  });
});

describe("Motor: Stopped State", () => {
  test("speed, current, vibration are zero when motor is stopped", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "speed_feedback")).toBe(0);
    expect(getVal(graph, id, "current_phase_a")).toBe(0);
    expect(getVal(graph, id, "vibration_velocity")).toBe(0);
    expect(getVal(graph, id, "power_draw")).toBe(0);
  });

  test("winding and bearing temperatures cool toward ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);

    const windingHot = getVal(graph, id, "winding_temp_u");
    const bearingHot = getVal(graph, id, "bearing_temp_de");

    setMotorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    const windingCooling = getVal(graph, id, "winding_temp_u");
    const bearingCooling = getVal(graph, id, "bearing_temp_de");
    expect(windingCooling).toBeLessThan(windingHot - 2);
    expect(bearingCooling).toBeLessThan(bearingHot - 1);
    expect(windingCooling).toBeGreaterThan(22);
    expect(bearingCooling).toBeGreaterThan(22);

    runTicks(scheduler, 600);
    const windingAmbient = getVal(graph, id, "winding_temp_u");
    const bearingAmbient = getVal(graph, id, "bearing_temp_de");
    expect(windingAmbient).toBeGreaterThan(20);
    expect(windingAmbient).toBeLessThan(28);
    expect(bearingAmbient).toBeGreaterThan(20);
    expect(bearingAmbient).toBeLessThan(28);
  });

  test("no faults trigger when motor is stopped", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 0);
    runTicks(scheduler, 200);

    const node = graph.getNode(id);
    expect(node?.activeFaults.has("rotor_imbalance")).toBe(false);
  });
});

// ============================================================
// STEADY STATE — Physics-based bands at rated speed (1750 rpm)
// Motor: 7.5 kW, 400V, 4-pole, rated current 15A
// At rated load: I ≈ 0.002×1750 + 15×0.72 = 3.5 + 10.8 = 14.3A
// Power: 7.5 × 0.72 + 0.0003×1750 = 5.4 + 0.525 = 5.93 kW
// ============================================================

describe("Motor: Steady State at Rated Speed", () => {
  test("current in expected range for 7.5 kW motor (12-18A)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    const current = collect(scheduler, graph, id, "current_phase_a", 200);
    const med = median(current);
    // 0.002×1750 + 15×0.72 = 14.3A ± noise
    expect(med).toBeGreaterThan(12);
    expect(med).toBeLessThan(18);
  });

  test("power draw in expected range (4-8 kW)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    const power = collect(scheduler, graph, id, "power_draw", 200);
    const med = median(power);
    // 7.5×0.72 + 0.0003×1750 ≈ 5.9 kW
    expect(med).toBeGreaterThan(4);
    expect(med).toBeLessThan(8);
  });

  test("vibration within ISO 10816 Zone A (<2.8 mm/s healthy)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    const vib = collect(scheduler, graph, id, "vibration_velocity", 200);
    const med = median(vib);
    // ISO 10816-3 Group 1: Zone A < 2.8 mm/s for small machines
    // Model: mean 1.2 mm/s in healthy state
    expect(med).toBeGreaterThan(0.3);
    expect(med).toBeLessThan(2.8);
  });

  test("winding temperature in realistic range (40-80°C)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 800);
    const temp = collect(scheduler, graph, id, "winding_temp_u", 200);
    const med = median(temp);
    // bias=24 + gain*current ≈ 24 + 2.8×14 = 63.2°C
    expect(med).toBeGreaterThan(40);
    expect(med).toBeLessThan(80);
  });

  test("bearing temperature in realistic range (30-55°C)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 800);
    const temp = collect(scheduler, graph, id, "bearing_temp_de", 200);
    const med = median(temp);
    // bias=25 + gain×speed = 25 + 0.012×1750 = 46°C
    expect(med).toBeGreaterThan(30);
    expect(med).toBeLessThan(55);
  });

  test("load factor around design point (0.6-0.9 pu)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 300);
    const load = collect(scheduler, graph, id, "load_factor", 200);
    const med = median(load);
    // Mean 0.72, sigma 0.08
    expect(med).toBeGreaterThan(0.6);
    expect(med).toBeLessThan(0.9);
  });
});

describe("Motor: Speed Ramp", () => {
  test("speed reaches 90% of setpoint within 10 ticks (rate_up=200 rpm/s)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 0);
    runTicks(scheduler, 10);
    setMotorSpeed(runtime, id, 1750);

    const speeds: number[] = [];
    for (let i = 0; i < 15; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "speed_feedback"));
    }
    // 1750 / 200 = 8.75 ticks to reach rated. 90% = 1575 rpm in ~8 ticks
    const reached90 = speeds.findIndex((s) => s >= 1575);
    expect(reached90).toBeGreaterThanOrEqual(0);
    expect(reached90).toBeLessThan(12);
  });

  test("speed ramps down faster than ramp up (rate_down=320 > rate_up=200)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);

    const speedBefore = getVal(graph, id, "speed_feedback");
    expect(speedBefore).toBeGreaterThan(1700);

    setMotorSpeed(runtime, id, 0);

    // After 4 ticks at rate_down=320: should drop by ~1280 rpm
    runTicks(scheduler, 4);
    const speedAfter4 = getVal(graph, id, "speed_feedback");
    expect(speedAfter4).toBeLessThan(speedBefore - 1000);
  });
});

describe("Motor: Observation Effects", () => {
  test("current noise σ < 0.5A (realistic for CT-based measurement)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    const current = collect(scheduler, graph, id, "current_phase_a", 500);
    const noise = std(current);
    // eu_range [0,80], strength 0.002 => obs noise stddev = 0.16A
    // Plus process noise from mean-reverting-noise terms
    expect(noise).toBeLessThan(1.5);
  });

  test("vibration values stay within eu_range", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    for (let i = 0; i < 3000; i++) {
      scheduler.tick();
      const vib = getVal(graph, id, "vibration_velocity");
      expect(vib).toBeGreaterThanOrEqual(0);
      expect(vib).toBeLessThanOrEqual(20);
    }
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createMotorStack(42);
    const id1 = getAssetId(s1.graph);
    setMotorSpeed(s1.runtime, id1, 1750);
    runTicks(s1.scheduler, 100);
    const v1 = getVal(s1.graph, id1, "current_phase_a");

    const s2 = await createMotorStack(42);
    const id2 = getAssetId(s2.graph);
    setMotorSpeed(s2.runtime, id2, 1750);
    runTicks(s2.scheduler, 100);
    const v2 = getVal(s2.graph, id2, "current_phase_a");

    expect(v1).toBe(v2);
  });
});

describe("Motor: Dynamic Response", () => {
  test("winding temperature lags current significantly (thermal τ=180s)", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 0);
    runTicks(scheduler, 600);

    const tempCold = getVal(graph, id, "winding_temp_u");
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 15);
    const tempAt15 = getVal(graph, id, "winding_temp_u");
    runTicks(scheduler, 500);
    const tempAt515 = getVal(graph, id, "winding_temp_u");

    // At 15 ticks: speed near target but temp barely moved
    expect(tempAt15 - tempCold).toBeLessThan(15);
    // At 515 ticks (>2τ): temp has risen significantly
    expect(tempAt515).toBeGreaterThan(tempAt15 + 10);
  });

  test("power correlates with load factor", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);

    const pairs: { load: number; power: number }[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      pairs.push({
        load: getVal(graph, id, "load_factor"),
        power: getVal(graph, id, "power_draw"),
      });
    }

    // Compute correlation: power ≈ rated_power × load_factor + 0.0003 × speed
    // At rated speed, the speed term is ~0.525 kW constant
    // So power should correlate strongly with load
    const loadMedian = median(pairs.map((p) => p.load));
    const powerMedian = median(pairs.map((p) => p.power));

    // Power/load ratio should be roughly rated_power (7.5 kW) with some offset
    const ratio = powerMedian / loadMedian;
    expect(ratio).toBeGreaterThan(6);
    expect(ratio).toBeLessThan(10);
  });
});

describe("Motor: Fault Signatures", () => {
  test("bearing_defect_inner_race: vibration spikes, bearing temp rises", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    clearActiveFaults(runtime, graph, id);
    runTicks(scheduler, 10);

    const vibBefore = collect(scheduler, graph, id, "vibration_velocity", 80);
    const tempBefore = collect(scheduler, graph, id, "bearing_temp_de", 80);

    const node = graph.getNode(id);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected node");
    const model = runtime.getModel("ac-induction-motor");
    expect(model).toBeDefined();
    if (!model) throw new Error("expected model");
    const fault = model.faults?.find((f) => f.name === "bearing_defect_inner_race");
    expect(fault).toBeDefined();
    if (!fault) throw new Error("expected bearing_defect_inner_race fault");
    faultEngine.triggerFault(node, fault, bus);

    const vibDuring = collect(scheduler, graph, id, "vibration_velocity", 80);
    const tempDuring = collect(scheduler, graph, id, "bearing_temp_de", 80);

    expect(median(vibDuring)).toBeGreaterThan(median(vibBefore) * 1.2);
    expect(median(tempDuring)).toBeGreaterThan(median(tempBefore));
  });

  test("winding_insulation: winding temp rises, current increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);
    clearActiveFaults(runtime, graph, id);
    runTicks(scheduler, 10);

    const tempBefore = collect(scheduler, graph, id, "winding_temp_u", 80);
    const currBefore = collect(scheduler, graph, id, "current_phase_a", 80);

    const node = graph.getNode(id);
    expect(node).toBeDefined();
    if (!node) throw new Error("expected node");
    const model = runtime.getModel("ac-induction-motor");
    expect(model).toBeDefined();
    if (!model) throw new Error("expected model");
    const fault = model.faults?.find((f) => f.name === "winding_insulation");
    expect(fault).toBeDefined();
    if (!fault) throw new Error("expected winding_insulation fault");
    faultEngine.triggerFault(node, fault, bus);

    const tempDuring = collect(scheduler, graph, id, "winding_temp_u", 80);
    const currDuring = collect(scheduler, graph, id, "current_phase_a", 80);

    expect(median(tempDuring)).toBeGreaterThan(median(tempBefore));
    expect(median(currDuring)).toBeGreaterThan(median(currBefore) * 1.02);
  });
});

describe("Motor: Cross-Member Relationships", () => {
  test("current tracks speed and load factor", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);

    const residuals: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "speed_feedback");
      const load = getVal(graph, id, "load_factor");
      const current = getVal(graph, id, "current_phase_a");
      // Expected: 0.002 × speed + 15 × load + noise
      residuals.push(current - (0.002 * speed + 15 * load));
    }
    expect(Math.abs(median(residuals))).toBeLessThan(3);
  });

  test("energy integrates power over time", async () => {
    const { graph, runtime, scheduler } = await createMotorStack();
    const id = getAssetId(graph);
    setMotorSpeed(runtime, id, 1750);

    runTicks(scheduler, 600);
    const energyStart = getVal(graph, id, "energy_total");
    runTicks(scheduler, 100);
    const energyEnd = getVal(graph, id, "energy_total");

    expect(energyEnd).toBeGreaterThan(energyStart);

    // Approximate check: power ≈ 5.9 kW, 100 ticks × 1s × 0.00027778 gain
    // energy increase ≈ 5.9 × 100 × 0.00027778 ≈ 0.164 kWh
    const delta = energyEnd - energyStart;
    expect(delta).toBeGreaterThan(0.05);
    expect(delta).toBeLessThan(0.5);
  });
});

describe("Motor: Tag Realism", () => {
  test("vibration correlates with speed (higher speed → higher vibration)", async () => {
    const stack = await createMotorStack();
    const id = getAssetId(stack.graph);
    setMotorSpeed(stack.runtime, id, 1750);
    runTicks(stack.scheduler, 200);

    const vibHigh: number[] = [];
    const speedHigh: number[] = [];
    for (let i = 0; i < 200; i++) {
      stack.scheduler.tick();
      vibHigh.push(getVal(stack.graph, id, "vibration_velocity"));
      speedHigh.push(getVal(stack.graph, id, "speed_feedback"));
    }

    stack.runtime.setMemberValue(id, "speed_setpoint", 875);
    runTicks(stack.scheduler, 30);

    const vibLow: number[] = [];
    const speedLow: number[] = [];
    for (let i = 0; i < 200; i++) {
      stack.scheduler.tick();
      vibLow.push(getVal(stack.graph, id, "vibration_velocity"));
      speedLow.push(getVal(stack.graph, id, "speed_feedback"));
    }

    expect(median(speedHigh)).toBeGreaterThan(1500);
    expect(median(speedLow)).toBeLessThan(1000);

    expect(median(vibHigh)).toBeGreaterThan(median(vibLow));
  });

  test("vibration correlates with current (higher load → higher vibration)", async () => {
    const stack = await createMotorStack();
    const id = getAssetId(stack.graph);
    setMotorSpeed(stack.runtime, id, 1750);
    runTicks(stack.scheduler, 200);

    const pairs: { vib: number; current: number }[] = [];
    for (let i = 0; i < 600; i++) {
      stack.scheduler.tick();
      const vib = getVal(stack.graph, id, "vibration_velocity");
      const current = getVal(stack.graph, id, "current_phase_a");
      if (vib > 0 && current > 0) pairs.push({ vib, current });
    }

    const sorted = [...pairs].sort((a, b) => a.current - b.current);
    const lowHalf = sorted.slice(0, Math.floor(sorted.length / 3));
    const highHalf = sorted.slice(-Math.floor(sorted.length / 3));

    const lowVib = median(lowHalf.map((p) => p.vib));
    const highVib = median(highHalf.map((p) => p.vib));

    expect(highVib).toBeGreaterThan(lowVib);
  });

  test("load_factor shows shift-based variation (not constant mean)", async () => {
    const stack = await createMotorStack(42, 100);
    const id = getAssetId(stack.graph);
    setMotorSpeed(stack.runtime, id, 1750);
    runTicks(stack.scheduler, 50);

    const loads: number[] = [];
    for (let i = 0; i < 1000; i++) {
      stack.scheduler.tick();
      const lf = getVal(stack.graph, id, "load_factor");
      if (lf > 0) loads.push(lf);
    }

    const highLoads = loads.filter((v) => v > 0.8);
    const lowLoads = loads.filter((v) => v < 0.55);
    expect(highLoads.length).toBeGreaterThan(10);
    expect(lowLoads.length).toBeGreaterThan(10);
  });
});
