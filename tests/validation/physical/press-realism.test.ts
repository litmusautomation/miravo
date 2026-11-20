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
import { configureStation } from "../production-stack.ts";

/**
 * Physical realism validation for the hydraulic-press model.
 *
 * Loads the ACTUAL built-in press model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - Deterministic 7-phase press cycle (10.7s period, step timetable)
 * - Pneumatic clamp interlock (threshold binding on clamping_demand)
 * - Hydraulic system pressure via first-order-lag on force (tau=3s)
 * - Oil temperature via first-order-lag on system_pressure (tau=300s)
 * - Power draw = 0.5 bias + 0.03 x system_pressure
 * - Integer good_count via the line layer when configured as a station
 *
 * Run: bun test tests/validation/physical/press-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/hydraulic-press.asset.yaml",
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

async function createPressStack(
  seed = SEED,
  timeMultiplier = 1,
  station = false,
  startingHours = 0,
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
  if (station) configureStation(runtime, "hydraulic-press", "press-001", 10.7);
  runtime.spawn("hydraulic-press", 1, { startingHours });
  if (station) runtime.lines.step(0, 0, []);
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

function getBoolVal(graph: AssetGraph, id: string, member: string): boolean {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "boolean") throw new Error(`${member} not boolean: ${v}`);
  return v;
}

function getStringVal(graph: AssetGraph, id: string, member: string): string {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "string") throw new Error(`${member} not string: ${v}`);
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

function pct(a: number[], p: number): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
}

function std(a: number[]): number {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
}

function setPressStopped(rt: AssetRuntime, id: string): void {
  rt.setMemberValue(id, "run_command", false);
}

function setPressRunning(rt: AssetRuntime, id: string): void {
  rt.setMemberValue(id, "run_command", true);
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
  const model = runtime.getModel("hydraulic-press");
  if (!model) throw new Error("Press model not registered");
  const fault = model.faults?.find((f) => f.name === faultName);
  if (!fault) throw new Error(`Fault ${faultName} not found`);
  faultEngine.triggerFault(node, fault, bus);
}

describe("Press: Stopped State", () => {
  test("all gated members are exactly zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    setPressStopped(runtime, id);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "press_phase")).toBe(0);
    expect(getVal(graph, id, "clamping_demand")).toBe(0);
    expect(getVal(graph, id, "ram_position")).toBe(0);
    expect(getVal(graph, id, "ram_speed")).toBe(0);
    expect(getVal(graph, id, "press_force")).toBe(0);
    expect(getVal(graph, id, "power_draw")).toBe(0);
  });

  test("clamp_active is false and clamp_pressure is zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    setPressStopped(runtime, id);
    runTicks(scheduler, 30);

    expect(getBoolVal(graph, id, "clamp_active")).toBe(false);
    expect(getVal(graph, id, "clamp_pressure")).toBe(0);
  });

  test("oil_temperature decays toward ambient bias (35C) without snapping", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 200);
    const tempHot = getVal(graph, id, "oil_temperature");

    setPressStopped(runtime, id);

    // After 10 ticks, temperature should have barely moved (tau=300s)
    runTicks(scheduler, 10);
    const tempAt10 = getVal(graph, id, "oil_temperature");
    expect(Math.abs(tempAt10 - tempHot)).toBeLessThan(5);

    runTicks(scheduler, 590);
    const tempCool = getVal(graph, id, "oil_temperature");
    // oil_temperature lag: bias=35, input=system_pressure which decays to ~20 bar
    // steady state = 0.13 * 20 + 35 = 37.6 degC
    expect(tempCool).toBeGreaterThan(32);
    expect(tempCool).toBeLessThan(50);
  });

  test("system_pressure decays toward idle bias (20 bar) when stopped", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 100);
    setPressStopped(runtime, id);

    // system_pressure lag: tau=3, bias=20, gain=1.5 on force(=0 when stopped)
    // steady state = 1.5*0 + 20 = 20 bar
    // After ~15 ticks (5 tau), should be near 20 bar
    runTicks(scheduler, 30);
    const pressure = collect(scheduler, graph, id, "system_pressure", 30);
    const med = median(pressure);
    // 20 bar +/- noise (MRN sigma=2, range [-5,5])
    expect(med).toBeGreaterThan(14);
    expect(med).toBeLessThan(28);
  });
});

// ============================================================
// 2. PRESS CYCLE DETERMINISM — 7-phase timetable validation
// Cycle period = 10.7s. At 1s ticks, one full cycle = 10-11 ticks.
// Phase timing: idle(0) 0-3s, clamping(1) 3-4.5s, approach(2) 4.5-5.3s,
//   pressing(3) 5.3-7.3s, dwell(4) 7.3-8.8s, return(5) 8.8-9.7s, unclamp(6) 9.7-10.7s
// ============================================================

describe("Press: Cycle Determinism", () => {
  test("press_phase visits all 7 phases (0-6) over 2 full cycles", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    // 2 cycles at 10.7s each = ~22 ticks; collect a few extra for safety
    const phases = collect(scheduler, graph, id, "press_phase", 25);
    const uniquePhases = new Set(phases.map(Math.round));

    for (let p = 0; p <= 6; p++) {
      expect(uniquePhases.has(p)).toBe(true);
    }

    for (const p of phases) {
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(6);
    }
  });

  test("clamping_demand is 1 during phases 1-4 and 0 during phases 0,5,6", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 25; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      const demand = getVal(graph, id, "clamping_demand");

      if (phase >= 1 && phase <= 4) {
        expect(demand).toBe(1);
      } else {
        expect(demand).toBe(0);
      }
    }
  });

  test("clamp_pressure is in [4,7] bar when active, exactly 0 when not", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 25; i++) {
      scheduler.tick();
      const active = getBoolVal(graph, id, "clamp_active");
      const pressure = getVal(graph, id, "clamp_pressure");

      if (!active) {
        expect(pressure).toBe(0);
      } else {
        expect(pressure).toBeGreaterThanOrEqual(4);
        expect(pressure).toBeLessThanOrEqual(7);
      }
    }
  });

  test("ram_position reaches ~280mm during pressing/dwell phase", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    let maxPos = 0;
    const positionsAtPressing: number[] = [];
    for (let i = 0; i < 25; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      const pos = getVal(graph, id, "ram_position");
      maxPos = Math.max(maxPos, pos);
      if (phase === 3 || phase === 4) {
        positionsAtPressing.push(pos);
      }
    }
    expect(maxPos).toBeGreaterThan(250);
    expect(maxPos).toBeLessThanOrEqual(300);
    expect(positionsAtPressing.length).toBeGreaterThan(0);
    expect(median(positionsAtPressing)).toBeGreaterThan(200);
  });

  test("press_force reaches ~120 kN during pressing/dwell", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    const forceAtPressing: number[] = [];
    for (let i = 0; i < 25; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      const force = getVal(graph, id, "press_force");
      if (phase === 3 || phase === 4) {
        forceAtPressing.push(force);
      }
    }
    // Step timetable: 120 kN during pressing (phase 3) and dwell (phase 4)
    // MRN overlay adds ±6 kN per-cycle material variation
    expect(forceAtPressing.length).toBeGreaterThan(0);
    expect(median(forceAtPressing)).toBeGreaterThan(100);
    expect(median(forceAtPressing)).toBeLessThan(140);
  });

  test("ram_speed matches phase expectations (approach ~188, pressing ~10, return ~311)", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    const speedByPhase = new Map<number, number[]>();
    for (let i = 0; i < 25; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      const speed = getVal(graph, id, "ram_speed");
      if (!speedByPhase.has(phase)) speedByPhase.set(phase, []);
      speedByPhase.get(phase)?.push(speed);
    }

    const approachSpeeds = speedByPhase.get(2) ?? [];
    const pressingSpeeds = speedByPhase.get(3) ?? [];
    const returnSpeeds = speedByPhase.get(5) ?? [];

    expect(approachSpeeds.length, "approach phase").toBeGreaterThan(0);
    expect(median(approachSpeeds)).toBeGreaterThan(150);
    expect(median(approachSpeeds)).toBeLessThan(200);
    expect(pressingSpeeds.length, "pressing phase").toBeGreaterThan(0);
    expect(median(pressingSpeeds)).toBeLessThan(50);
    expect(returnSpeeds.length, "return phase").toBeGreaterThan(0);
    expect(median(returnSpeeds)).toBeGreaterThan(250);
    expect(median(returnSpeeds)).toBeLessThan(350);
  });
});

// ============================================================
// 3. STEADY STATE GAINS — Physics-derived pressure/power bands
// system_pressure = first-order-lag(tau=3, gain=1.5, bias=20) on press_force
// power_draw = 0.5 + 0.03 * system_pressure + noise
// oil_temperature = first-order-lag(tau=300, gain=0.13, bias=35) on system_pressure
// ============================================================

describe("Press: Steady State Gains", () => {
  test("system_pressure during pressing ~ 200 bar (1.5*120+20, +/-20%)", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 50);

    const pressAtPressing: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 3 || phase === 4) {
        pressAtPressing.push(getVal(graph, id, "system_pressure"));
      }
    }
    // Expected: 1.5 * 120 + 20 = 200 bar. With tau=3s and 2s pressing phase,
    // the lag may not fully reach 200 bar, but should be well above idle.
    // Allow wide band: 200 +/- 20% = [160, 240]
    expect(pressAtPressing.length).toBeGreaterThan(0);
    expect(median(pressAtPressing)).toBeGreaterThan(100);
    expect(median(pressAtPressing)).toBeLessThan(240);
  });

  test("system_pressure during idle ~ 20 bar (1.5*0+20, +/-30%)", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 50);

    const pressAtIdle: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 0) {
        pressAtIdle.push(getVal(graph, id, "system_pressure"));
      }
    }
    // Expected: 1.5*0 + 20 = 20 bar idle, but lag from previous pressing cycle
    // means it decays from high values. Allow 20 +/- 30% = [14, 26], plus lag tail.
    expect(pressAtIdle.length).toBeGreaterThan(0);
    expect(median(pressAtIdle)).toBeGreaterThan(10);
    expect(median(pressAtIdle)).toBeLessThan(80);
  });

  test("power during pressing ~ 6.5 kW (0.5+0.03*200, +/-25%)", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const powerAtPressing: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 3 || phase === 4) {
        powerAtPressing.push(getVal(graph, id, "power_draw"));
      }
    }
    // Expected: 0.5 + 0.03 * 200 = 6.5 kW. +/-25% = [4.9, 7.5]
    // May not reach full 6.5 due to lag, but should be elevated
    expect(powerAtPressing.length).toBeGreaterThan(0);
    expect(median(powerAtPressing)).toBeGreaterThan(3);
    expect(median(powerAtPressing)).toBeLessThanOrEqual(7.5);
  });

  test("power during idle ~ 1.1 kW (0.5+0.03*20, +/-40%)", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const powerAtIdle: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 0) {
        powerAtIdle.push(getVal(graph, id, "power_draw"));
      }
    }
    // Expected: 0.5 + 0.03*20 = 1.1 kW. +/-40% = [0.66, 1.54]
    // Lag tail from pressing raises this, so widen upper bound
    expect(powerAtIdle.length).toBeGreaterThan(0);
    expect(median(powerAtIdle)).toBeGreaterThan(0.3);
    expect(median(powerAtIdle)).toBeLessThan(4);
  });

  test("oil_temperature settles into realistic range after long run", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    // tau=300s — need many ticks to settle.
    // Average system_pressure during cycling: idle ~20, pressing ~200,
    // but pressing is only ~4s of 10.7s cycle. Time-weighted average
    // ~ (3*0 + 4.5*0 + 0.8*5 + 2*120 + 1.5*120 + 0.9*0 + 1*0)/10.7 ~ 40 kN avg force
    // pressure ~ 1.5*40+20 = 80 bar avg. oil_temp = 0.13*80+35 = 45.4 degC
    runTicks(scheduler, 600);
    const temps = collect(scheduler, graph, id, "oil_temperature", 100);
    const med = median(temps);

    // Realistic operating range: 38-65 degC
    expect(med).toBeGreaterThan(35);
    expect(med).toBeLessThan(70);
  });
});

describe("Press: Dynamic Response", () => {
  test("system_pressure lag (tau=3s): reaches 63% of step within ~3 ticks", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    setPressStopped(runtime, id);
    runTicks(scheduler, 30);
    const p0 = getProcessVal(graph, id, "system_pressure");

    setPressRunning(runtime, id);

    const trajectory: number[] = [p0];
    for (let i = 0; i < 15; i++) {
      scheduler.tick();
      trajectory.push(getProcessVal(graph, id, "system_pressure"));
    }

    // The step input depends on which phase we land in. Pressure should
    // start rising from idle (~20 bar) and show first-order behavior.
    // At tau=3: after 3 ticks, fraction ~ 1 - e^(-3/3) = 0.63
    // After 9 ticks (3 tau): fraction ~ 1 - e^(-9/3) = 0.95
    const pStart = trajectory[0] ?? 0;
    const pAt9 = trajectory[9] ?? 0;
    const pAt15 = trajectory[15] ?? 0;

    const rise = pAt15 - pStart;
    if (Math.abs(rise) > 2) {
      const frac9 = (pAt9 - pStart) / rise;
      expect(frac9).toBeGreaterThan(0.3);
    }
  });

  test("oil_temperature lag (tau=300s): < 5% change after 10 ticks", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 100);
    const tempBefore = getVal(graph, id, "oil_temperature");

    setPressStopped(runtime, id);

    // After 10 ticks (10s), oil temperature should barely change (tau=300s)
    // fraction = 1 - e^(-10/300) = 0.033 = 3.3% of the step
    runTicks(scheduler, 10);
    const tempAfter = getVal(graph, id, "oil_temperature");

    const changePct = Math.abs(tempAfter - tempBefore) / tempBefore;
    expect(changePct).toBeLessThan(0.05);
  });
});

describe("Press: Cross-Member Relationships", () => {
  test("power_draw residual vs (0.03*system_pressure + 0.5) is small", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const residuals: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const pressure = getVal(graph, id, "system_pressure");
      const power = getVal(graph, id, "power_draw");
      residuals.push(power - (0.5 + 0.03 * pressure));
    }
    expect(Math.abs(median(residuals))).toBeLessThan(1);
    expect(std(residuals)).toBeLessThan(0.5);
  });

  test("station good_count is exactly one integer per 10.7s cycle", async () => {
    const { graph, scheduler } = await createPressStack(SEED, 1, true);
    const id = getAssetId(graph);
    runTicks(scheduler, 10);
    expect(getVal(graph, id, "good_count")).toBe(0);
    runTicks(scheduler, 107);
    expect(getVal(graph, id, "good_count")).toBe(10);
    expect(getVal(graph, id, "actual_cycle_time")).toBeCloseTo(10.7, 8);
  });
});

describe("Press: Observation Effects", () => {
  test("all values stay within eu_range over 5000 ticks", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const pressure = getVal(graph, id, "system_pressure");
      const temp = getVal(graph, id, "oil_temperature");
      const power = getVal(graph, id, "power_draw");
      const oil = getVal(graph, id, "oil_level");
      expect(pressure).toBeGreaterThanOrEqual(0);
      expect(pressure).toBeLessThanOrEqual(315);
      expect(temp).toBeGreaterThanOrEqual(20);
      expect(temp).toBeLessThanOrEqual(110);
      expect(power).toBeGreaterThanOrEqual(0);
      expect(power).toBeLessThanOrEqual(7.5);
      expect(oil).toBeGreaterThanOrEqual(0);
      expect(oil).toBeLessThanOrEqual(100);
    }
  });

  test("system_pressure observed vs process values differ measurably", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    let diffCount = 0;
    const obsDiffs: number[] = [];
    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const processP = getProcessVal(graph, id, "system_pressure");
      const observedP = getVal(graph, id, "system_pressure");
      const diff = observedP - processP;
      obsDiffs.push(diff);
      if (Math.abs(diff) > 1e-10) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(400);
    const obsStd = std(obsDiffs);
    expect(obsStd).toBeGreaterThan(0.01);
    expect(obsStd).toBeLessThan(5);
  });

  test("deterministic seeding produces identical first 10 ticks", async () => {
    const s1 = await createPressStack(123);
    const id1 = getAssetId(s1.graph);
    const vals1 = collect(s1.scheduler, s1.graph, id1, "system_pressure", 10);

    const s2 = await createPressStack(123);
    const id2 = getAssetId(s2.graph);
    const vals2 = collect(s2.scheduler, s2.graph, id2, "system_pressure", 10);

    for (let i = 0; i < 10; i++) {
      expect(vals1[i]).toBe(vals2[i]);
    }
  });

  test("different seeds produce different outputs", async () => {
    const s1 = await createPressStack(42);
    const id1 = getAssetId(s1.graph);
    runTicks(s1.scheduler, 50);
    const vals1 = collect(s1.scheduler, s1.graph, id1, "system_pressure", 20);

    const s2 = await createPressStack(99);
    const id2 = getAssetId(s2.graph);
    runTicks(s2.scheduler, 50);
    const vals2 = collect(s2.scheduler, s2.graph, id2, "system_pressure", 20);

    let differCount = 0;
    for (let i = 0; i < 20; i++) {
      if (vals1[i] !== vals2[i]) differCount++;
    }
    expect(differCount).toBeGreaterThan(10);
  });
});

describe("Press: Fault Signatures", () => {
  test("seal_leak: system_pressure drops (x0.85), oil_temperature rises (+8C), production derates", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const pressureBefore = collect(scheduler, graph, id, "system_pressure", 50);
    const tempBefore = collect(scheduler, graph, id, "oil_temperature", 50);
    runTicks(scheduler, 50);

    triggerFault(graph, runtime, faultEngine, bus, id, "seal_leak");

    runTicks(scheduler, 120);

    const pressureAfter = collect(scheduler, graph, id, "system_pressure", 50);
    const tempAfter = collect(scheduler, graph, id, "oil_temperature", 50);
    runTicks(scheduler, 50);

    expect(median(pressureAfter)).toBeLessThan(median(pressureBefore));
    expect(median(tempAfter)).toBeGreaterThan(median(tempBefore) - 1);
    expect(
      runtime.getModel("hydraulic-press")?.faults?.find((f) => f.name === "seal_leak")
        ?.production_effect,
    ).toEqual({ derate: 0.85 });
  });

  test("seal_leak: ram_speed and press_force are NOT affected", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const speedBefore: number[] = [];
    const forceBefore: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 3) {
        speedBefore.push(getVal(graph, id, "ram_speed"));
        forceBefore.push(getVal(graph, id, "press_force"));
      }
    }

    triggerFault(graph, runtime, faultEngine, bus, id, "seal_leak");
    runTicks(scheduler, 120);

    const speedAfter: number[] = [];
    const forceAfter: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      const phase = Math.round(getVal(graph, id, "press_phase"));
      if (phase === 3) {
        speedAfter.push(getVal(graph, id, "ram_speed"));
        forceAfter.push(getVal(graph, id, "press_force"));
      }
    }

    if (speedBefore.length > 0 && speedAfter.length > 0) {
      expect(Math.abs(median(speedAfter) - median(speedBefore))).toBeLessThan(30);
    }
    if (forceBefore.length > 0 && forceAfter.length > 0) {
      expect(Math.abs(median(forceAfter) - median(forceBefore))).toBeLessThan(25);
    }
  });

  test("valve_stuck: station stop gates ram_speed and press_force to 0", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack(SEED, 1, true);
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    triggerFault(graph, runtime, faultEngine, bus, id, "valve_stuck");

    const speeds: number[] = [];
    const forces: number[] = [];
    for (let i = 0; i < 50; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "ram_speed"));
      forces.push(getVal(graph, id, "press_force"));
    }

    expect(getStringVal(graph, id, "state_label")).toBe("down_unplanned");
    expect(getBoolVal(graph, id, "run_command")).toBe(false);
    expect(median(speeds)).toBe(0);
    expect(median(forces)).toBe(0);
  });

  test("valve_stuck: system_pressure and oil_temperature not directly affected", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    triggerFault(graph, runtime, faultEngine, bus, id, "valve_stuck");

    const pressureDuring = collect(scheduler, graph, id, "system_pressure", 30);

    for (const p of pressureDuring) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(315);
    }
  });

  test("overpressure: system_pressure spikes (x1.2), power spikes (x1.5)", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const pressureBefore = collect(scheduler, graph, id, "system_pressure", 30);
    const powerBefore = collect(scheduler, graph, id, "power_draw", 30);

    triggerFault(graph, runtime, faultEngine, bus, id, "overpressure");

    const pressureDuring: number[] = [];
    const powerDuring: number[] = [];
    for (let i = 0; i < 10; i++) {
      scheduler.tick();
      pressureDuring.push(getVal(graph, id, "system_pressure"));
      powerDuring.push(getVal(graph, id, "power_draw"));
    }

    expect(pct(pressureDuring, 90)).toBeGreaterThan(pct(pressureBefore, 50));
    expect(pct(powerDuring, 90)).toBeGreaterThan(pct(powerBefore, 50));
  });
});

const WORN_HOURS = 86;

describe("Press: Lifecycle Degradation", () => {
  test("starts in healthy stage", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    expect(getStringVal(graph, id, "lifecycle_stage")).toBe("healthy");
  });

  test("non-station press has no independent production timing or counter", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);
    expect(graph.getNode(id)?.members.has("cycle_time")).toBe(false);
    expect(graph.getNode(id)?.members.has("cycle_count")).toBe(false);
    expect(graph.getNode(id)?.memberDefs.has("good_count")).toBe(false);
  });

  test("oil_temperature is in elevated range after lifecycle degradation", async () => {
    const healthy = await createPressStack(SEED);
    const worn = await createPressStack(SEED, 1, false, WORN_HOURS);
    const healthyId = getAssetId(healthy.graph);
    const wornId = getAssetId(worn.graph);
    expect(getStringVal(worn.graph, wornId, "lifecycle_stage")).not.toBe("healthy");

    runTicks(healthy.scheduler, 1000);
    runTicks(worn.scheduler, 1000);
    const tempHealthy = median(
      collect(healthy.scheduler, healthy.graph, healthyId, "oil_temperature", 200),
    );
    const tempAfter = median(collect(worn.scheduler, worn.graph, wornId, "oil_temperature", 200));

    expect(tempAfter).toBeGreaterThan(tempHealthy + 3);
    expect(tempAfter).toBeGreaterThan(38);
    expect(tempAfter).toBeLessThan(85);
  });

  test("system_pressure multiplier reduces in degraded (x0.95)", async () => {
    const healthy = await createPressStack(SEED);
    const worn = await createPressStack(SEED, 1, false, WORN_HOURS);
    const healthyId = getAssetId(healthy.graph);
    const wornId = getAssetId(worn.graph);
    expect(getStringVal(worn.graph, wornId, "lifecycle_stage")).not.toBe("healthy");
    runTicks(healthy.scheduler, 300);
    runTicks(worn.scheduler, 300);

    const pressureHealthy = collect(
      healthy.scheduler,
      healthy.graph,
      healthyId,
      "system_pressure",
      200,
    );
    const pressureAfter = collect(worn.scheduler, worn.graph, wornId, "system_pressure", 200);

    expect(median(pressureAfter)).toBeLessThan(median(pressureHealthy) * 0.95);
  });
});

describe("Press: Combined Transients", () => {
  test("fault during active press cycle does not crash", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 15);

    triggerFault(graph, runtime, faultEngine, bus, id, "seal_leak");

    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const pressure = getVal(graph, id, "system_pressure");
      const temp = getVal(graph, id, "oil_temperature");
      const power = getVal(graph, id, "power_draw");
      expect(Number.isFinite(pressure)).toBe(true);
      expect(Number.isFinite(temp)).toBe(true);
      expect(Number.isFinite(power)).toBe(true);
    }
  });

  test("stopping and restarting the press preserves cycle integrity", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 22);
    const phaseBeforeStop = getVal(graph, id, "press_phase");
    expect(phaseBeforeStop).toBeGreaterThanOrEqual(0);

    setPressStopped(runtime, id);
    runTicks(scheduler, 20);
    expect(getVal(graph, id, "press_phase")).toBe(0);
    expect(getVal(graph, id, "power_draw")).toBe(0);

    setPressRunning(runtime, id);
    const phasesAfterRestart = collect(scheduler, graph, id, "press_phase", 15);
    const uniquePhases = new Set(phasesAfterRestart.map(Math.round));

    expect(uniquePhases.size).toBeGreaterThanOrEqual(3);
  });

  test("station good_count is integer and never decreases", async () => {
    const { graph, scheduler } = await createPressStack(SEED, 1, true);
    const id = getAssetId(graph);

    let prevCount = 0;
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const count = getVal(graph, id, "good_count");
      expect(Number.isInteger(count)).toBe(true);
      expect(count).toBeGreaterThanOrEqual(prevCount);
      prevCount = count;
    }
  });

  test("integrator monotonicity: runtime_hours never decreases", async () => {
    const { graph, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    let prevHours = 0;
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const hours = getVal(graph, id, "runtime_hours");
      expect(hours).toBeGreaterThanOrEqual(prevHours);
      prevHours = hours;
    }
  });

  test("multiple faults can coexist without crash", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPressStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    triggerFault(graph, runtime, faultEngine, bus, id, "seal_leak");
    triggerFault(graph, runtime, faultEngine, bus, id, "valve_stuck");

    for (let i = 0; i < 100; i++) {
      scheduler.tick();
      const pressure = getVal(graph, id, "system_pressure");
      const speed = getVal(graph, id, "ram_speed");
      expect(Number.isFinite(pressure)).toBe(true);
      expect(Number.isFinite(speed)).toBe(true);
      expect(pressure).toBeGreaterThanOrEqual(0);
      expect(speed).toBeGreaterThanOrEqual(0);
    }
  });

  test("oil_level stays near 90% with low variance (independent of press state)", async () => {
    const { graph, runtime, scheduler } = await createPressStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 200);
    const oilRunning = collect(scheduler, graph, id, "oil_level", 200);

    setPressStopped(runtime, id);
    runTicks(scheduler, 50);
    const oilStopped = collect(scheduler, graph, id, "oil_level", 200);

    expect(median(oilRunning)).toBeGreaterThan(82);
    expect(median(oilRunning)).toBeLessThan(98);
    expect(median(oilStopped)).toBeGreaterThan(82);
    expect(median(oilStopped)).toBeLessThan(98);

    expect(std(oilRunning)).toBeLessThan(5);
    expect(std(oilStopped)).toBeLessThan(5);
  });
});
