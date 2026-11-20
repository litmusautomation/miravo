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
 * Physical realism validation for the centrifugal-pump model.
 *
 * Loads the ACTUAL built-in pump model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - KSB pump affinity laws (flow/head vs speed)
 * - ISO 10816-3 vibration severity zones
 * - Endress+Hauser / Yokogawa sensor accuracy specs
 * - Real pump thermal time constants
 *
 * Run: bun test tests/validation/physical/pump-realism.test.ts
 */

const PUMP_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/centrifugal-pump.asset.yaml",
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

async function createPumpStack(
  seed = SEED,
  timeMultiplier = 1,
  lifecycleScale = 1,
  startingHours = 0,
  parameterOverrides: Readonly<Record<string, number>> = {},
): Promise<SimStack> {
  const loaded = await loadAssetModel(PUMP_MODEL_PATH);
  const model =
    lifecycleScale === 1 || !loaded.lifecycle
      ? loaded
      : {
          ...loaded,
          lifecycle: {
            ...loaded.lifecycle,
            stages: loaded.lifecycle.stages.map((stage) => ({
              ...stage,
              duration_hours: [
                stage.duration_hours[0] * lifecycleScale,
                stage.duration_hours[1] * lifecycleScale,
              ] as [number, number],
            })),
          },
        };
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
  runtime.spawn("centrifugal-pump", 1, { startingHours, parameterOverrides });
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

function pct(a: number[], p: number): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
}

function std(a: number[]): number {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
}

function getProcessVal(graph: AssetGraph, id: string, member: string): number {
  const v = graph.getNode(id)?.previousProcessValues.get(member);
  if (typeof v !== "number") throw new Error(`${member} process value not numeric: ${v}`);
  return v;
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
  const model = runtime.getModel("centrifugal-pump");
  if (!model) throw new Error("Pump model not registered");
  const fault = model.faults?.find((f) => f.name === faultName);
  if (!fault) throw new Error(`Fault ${faultName} not found`);
  faultEngine.triggerFault(node, fault, bus);
}

function setPumpSpeed(rt: AssetRuntime, id: string, rpm: number): void {
  rt.setMemberValue(id, "speed_command", rpm);
  rt.setMemberValue(id, "run_command", rpm > 0);
}

describe("Pump: Stopped State", () => {
  test("process values are exactly zero for gated members when stopped", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getProcessVal(graph, id, "flow_rate")).toBe(0);
    expect(getProcessVal(graph, id, "motor_current")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_baseline")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_axial")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_radial")).toBe(0);
  });

  test("observed values are exactly zero for gated members when stopped", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "flow_rate")).toBe(0);
    expect(getVal(graph, id, "motor_current")).toBe(0);
    expect(getVal(graph, id, "vibration_baseline")).toBe(0);
    expect(getVal(graph, id, "vibration_radial")).toBe(0);
  });

  test("differential head is near zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    // Head = (discharge - suction) × 10.2 + head_offset
    // At rest: discharge ≈ suction (2.0 bar), so head ≈ 0
    expect(Math.abs(getVal(graph, id, "differential_head"))).toBeLessThan(2);
  });

  test("bearing temperature cools toward ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);

    const hotTemp = getVal(graph, id, "bearing_temperature");

    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    const coolingTemp = getVal(graph, id, "bearing_temperature");
    expect(coolingTemp).toBeLessThan(hotTemp - 2);
    expect(coolingTemp).toBeGreaterThan(22);

    runTicks(scheduler, 400);
    const ambientTemp = getVal(graph, id, "bearing_temperature");
    expect(ambientTemp).toBeGreaterThan(20);
    expect(ambientTemp).toBeLessThan(28);
  });

  test("cavitation does NOT trigger when pump is stopped", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 200);

    const node = graph.getNode(id);
    expect(node?.activeFaults.has("cavitation")).toBe(false);
  });
});

// ============================================================
// STEADY STATE — Physics-based bands at 1500 rpm
// Pump rated: 50 m³/h, 30 m head at 1750 rpm, 15 kW
// Affinity: flow ∝ speed (linear), head ∝ speed² (quadratic)
// At 1500 rpm: flow = 50×(1500/1750) = 42.86 m³/h
//              head = 30×(1500/1750)² = 22.04 m
// Tolerances include process variation + observation noise.
// ============================================================

describe("Pump: Steady State at 1500 rpm", () => {
  test("flow matches affinity law prediction (±15%)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const flow = collect(scheduler, graph, id, "flow_rate", 300);
    const med = median(flow);
    // KSB affinity: flow = 50 × (1500/1750) = 42.86 m³/h
    // ±15% → [36.4, 49.3], rounded to [36, 50]
    // Includes process MRN (σ=1.5 m³/h) + observation noise (σ=0.2 m³/h)
    expect(med).toBeGreaterThan(36);
    expect(med).toBeLessThan(50);
  });

  test("differential head follows quadratic affinity (±18%)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const head = collect(scheduler, graph, id, "differential_head", 200);
    const med = median(head);
    // KSB affinity: head = 30 × (1500/1750)² = 22.04 m
    // Model: P = 2.0 + 9.6e-7 × 1500² = 4.16 bar, head = (4.16-2.0)×10.2 = 22.0 m
    // ±18% → [18.1, 26.0], rounded to [18, 26]
    // Includes hydraulic MRN (σ=0.06 bar → ~0.6 m) + observation noise
    expect(med).toBeGreaterThan(18);
    expect(med).toBeLessThan(26);
  });

  test("motor current in expected range for 15 kW pump", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const curr = collect(scheduler, graph, id, "motor_current", 200);
    const med = median(curr);
    // I_rated = P / (√3 × V × PF) = 15000 / (1.732 × 400 × 0.85) ≈ 25.5A
    // At 1500/1750 partial load: ~20A. Model: 0.012×1500 + 0.03×43 ≈ 19.3A
    // Band [15, 28] covers partial to rated load range
    expect(med).toBeGreaterThan(15);
    expect(med).toBeLessThan(28);
  });

  test("vibration baseline within ISO 10816 Zone A (<1.8 mm/s healthy)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const vib = collect(scheduler, graph, id, "vibration_baseline", 200);
    const med = median(vib);
    // ISO 10816-3 Group 2 (15-300 kW): Zone A < 2.3 mm/s (newly commissioned)
    // Healthy pump MRN mean=0.5 mm/s. Band [0.1, 1.8] = Zone A compliance.
    expect(med).toBeGreaterThan(0.1);
    expect(med).toBeLessThan(1.8);
  });

  test("bearing temperature in realistic range", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const temp = collect(scheduler, graph, id, "bearing_temperature", 200);
    const med = median(temp);
    // First-order-lag: T = 28 + 0.018×1500 = 55°C at steady state
    // MRN adds ±4°C process variation. Band [40, 70] = ±27% around 55°C.
    // SKF bearing guidelines: normal operating 40-70°C for grease-lubricated
    expect(med).toBeGreaterThan(40);
    expect(med).toBeLessThan(70);
  });
});

// ============================================================
// AFFINITY LAW COMPLIANCE — Multi-speed validation
// Rated: 50 m³/h, 30 m head at 1750 rpm
// KSB affinity laws: Q ∝ N (first power), H ∝ N² (second power)
// Tolerances: ±10% for flow (linear, lower process noise)
//             ±20% for head (quadratic, amplifies noise at low speeds)
// These tolerances are on OBSERVED values including process variation
// and observation noise — not a claim about the model's theoretical
// accuracy, which is limited by MRN process variation terms.
// ============================================================

describe("Pump: Affinity Law Compliance", () => {
  test("flow follows linear affinity law across speeds (±10%)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);

    for (const speed of [1000, 1200, 1500, 1750]) {
      setPumpSpeed(runtime, id, speed);
      runTicks(scheduler, 600);
      const flow = collect(scheduler, graph, id, "flow_rate", 200);
      const med = median(flow);
      // KSB affinity: Q = Q_rated × (N/N_rated) = 50 × (speed/1750)
      // 1000→28.6, 1200→34.3, 1500→42.9, 1750→50.0 m³/h
      const expected = 50 * (speed / 1750);
      const error = Math.abs(med - expected) / expected;
      expect(error).toBeLessThan(0.1);
    }
  });

  test("flow scales with the pump's own rated_flow and rated_rpm (±10%)", async () => {
    for (const [ratedFlow, ratedRpm, speed] of [
      [10, 1750, 1500],
      [200, 1750, 1500],
      [120, 1450, 1450],
    ] as const) {
      const { graph, runtime, scheduler } = await createPumpStack(SEED, 1, 1, 0, {
        rated_flow: ratedFlow,
        rated_rpm: ratedRpm,
      });
      const id = getAssetId(graph);
      setPumpSpeed(runtime, id, speed);
      runTicks(scheduler, 600);
      const med = median(collect(scheduler, graph, id, "flow_rate", 300));
      const expected = ratedFlow * (speed / ratedRpm);
      expect(Math.abs(med - expected) / expected).toBeLessThan(0.1);
    }
  });

  test("head follows quadratic affinity law across speeds (±20%)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);

    for (const speed of [1000, 1200, 1500, 1750]) {
      setPumpSpeed(runtime, id, speed);
      runTicks(scheduler, 600);
      const head = collect(scheduler, graph, id, "differential_head", 200);
      const med = median(head);
      // KSB affinity: H = H_rated × (N/N_rated)² = 30 × (speed/1750)²
      // 1000→9.8, 1200→14.1, 1500→22.0, 1750→30.0 m
      const expected = 30 * (speed / 1750) ** 2;
      const error = Math.abs(med - expected) / expected;
      // ±20% needed because quadratic amplifies speed noise at low RPM
      // and hydraulic MRN (σ=0.06 bar → ~0.6 m) is significant vs 9.8 m
      expect(error).toBeLessThan(0.2);
    }
  });

  test("pressure at rated speed matches rated head (±10%)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1750);
    runTicks(scheduler, 600);

    const pressure = collect(scheduler, graph, id, "discharge_pressure", 200);
    const head = collect(scheduler, graph, id, "differential_head", 200);
    const medP = median(pressure);
    const medH = median(head);

    // P = suction + pressure_coeff × speed² = 2.0 + 9.6e-7 × 1750² = 4.94 bar
    // head = (P - suction) × 10.2 = 2.94 × 10.2 = 30.0 m
    // ±10%: P ∈ [4.45, 5.44], head ∈ [27.0, 33.0]
    expect(medP).toBeGreaterThan(4.4);
    expect(medP).toBeLessThan(5.5);
    expect(medH).toBeGreaterThan(27);
    expect(medH).toBeLessThan(33);
  });
});

describe("Pump: Observation Effects", () => {
  test("all values stay within eu_range (clamping works)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const flow = getVal(graph, id, "flow_rate");
      const vib = getVal(graph, id, "vibration_radial");
      expect(flow).toBeGreaterThanOrEqual(0);
      expect(flow).toBeLessThanOrEqual(200);
      expect(vib).toBeGreaterThanOrEqual(0);
      expect(vib).toBeLessThanOrEqual(20);
    }
  });

  test("flow variability σ < 2 m³/h at steady state", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);
    const flow = collect(scheduler, graph, id, "flow_rate", 500);
    const noise = std(flow);
    // Endress+Hauser Promag W: ±0.5% of reading ≈ 0.2 m³/h at 43 m³/h
    // Process MRN σ=1.5 m³/h (dominant) + obs white_noise σ=0.2 m³/h
    // Combined σ ≈ √(1.5² + 0.2²) ≈ 1.51, so a <2 m³/h band is realistic.
    expect(noise).toBeLessThan(2.0);
  });

  test("observation noise is measurably different from process values", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    let diffCount = 0;
    const obsDiffs: number[] = [];
    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const processFlow = getProcessVal(graph, id, "flow_rate");
      const observedFlow = getVal(graph, id, "flow_rate");
      const diff = observedFlow - processFlow;
      obsDiffs.push(diff);
      if (Math.abs(diff) > 1e-10) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(400);

    // Observation noise σ should match white_noise strength × eu_range
    // flow: strength=0.001, span=200 → expected σ ≈ 0.2 m³/h
    const obsσ = std(obsDiffs);
    expect(obsσ).toBeGreaterThan(0.05);
    expect(obsσ).toBeLessThan(0.5);
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createPumpStack(42);
    const id1 = getAssetId(s1.graph);
    setPumpSpeed(s1.runtime, id1, 1500);
    runTicks(s1.scheduler, 100);
    const f1 = getVal(s1.graph, id1, "flow_rate");

    const s2 = await createPumpStack(42);
    const id2 = getAssetId(s2.graph);
    setPumpSpeed(s2.runtime, id2, 1500);
    runTicks(s2.scheduler, 100);
    const f2 = getVal(s2.graph, id2, "flow_rate");

    expect(f1).toBe(f2);
  });
});

describe("Pump: Dynamic Response", () => {
  test("speed reaches 90% within 8 ticks (slew rate 220 rpm/s)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 10);
    setPumpSpeed(runtime, id, 1500);

    // Slew rate = 220 rpm/s, target = 1500 rpm → time to 90% = 1350/220 ≈ 6.1s
    const speeds: number[] = [];
    for (let i = 0; i < 15; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "speed_feedback"));
    }
    const reached90 = speeds.findIndex((s) => s >= 1350);
    expect(reached90).toBeGreaterThanOrEqual(0);
    expect(reached90).toBeLessThan(10);
  });

  test("discharge pressure follows first-order lag (τ=5s) on speed step", async () => {
    // After speed_feedback holds at setpoint, the lag input (speed²) is fixed. Measure
    // process-layer discharge_pressure so observation noise does not swamp PT1 shape.
    // discharge_pressure = first-order-lag(τ=5s) on (P_coeff×N² + suction) + small MRN.
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 40);

    setPumpSpeed(runtime, id, 1500);
    const trajectory: number[] = [];
    for (let t = 0; t < 60 && trajectory.length < 21; t++) {
      scheduler.tick();
      const sp = getVal(graph, id, "speed_feedback");
      if (sp < 1499) continue;
      trajectory.push(getProcessVal(graph, id, "discharge_pressure"));
    }
    expect(trajectory.length).toBe(21);

    const p0Raw = trajectory[0];
    expect(p0Raw).toBeDefined();
    if (p0Raw === undefined) throw new Error("expected trajectory[0]");
    const p0 = p0Raw;

    const pFinal = median(trajectory.slice(-5));
    const rise = pFinal - p0;
    expect(rise).toBeGreaterThan(1.0);

    // Discrete PT1: fraction toward steady state ≈ 1 - exp(-k·dt/τ); dt=1s, τ=5s
    // k=5 → ~0.63, k=10 → ~0.86, k=15 → ~0.95. MRN (σ=0.06 bar) widens bands slightly.
    const frac = (k: number) => {
      const p = trajectory[k];
      if (p === undefined) throw new Error(`missing trajectory[${k}]`);
      return (p - p0) / rise;
    };
    expect(frac(5)).toBeGreaterThan(0.48);
    expect(frac(5)).toBeLessThan(0.82);
    expect(frac(10)).toBeGreaterThan(0.74);
    expect(frac(10)).toBeLessThan(1.02);
    expect(frac(15)).toBeGreaterThan(0.88);
  });

  test("bearing temp lags speed significantly (thermal τ=120s)", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 400);

    const tempCold = getVal(graph, id, "bearing_temperature");
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 10);
    const tempAt10 = getVal(graph, id, "bearing_temperature");
    runTicks(scheduler, 200);
    const tempAt210 = getVal(graph, id, "bearing_temperature");

    // First-order τ=120s: at 10s, fraction = 1-e^(-10/120) ≈ 8% of step
    // T_final ≈ 28 + 0.018×1500 = 55°C, step ≈ 33°C, 8% = 2.6°C rise
    expect(tempAt10 - tempCold).toBeLessThan(10);
    // At 210s, fraction = 1-e^(-210/120) ≈ 83% → rise ≈ 27°C
    expect(tempAt210).toBeGreaterThan(tempAt10 + 5);
  });

  test("flow correlates positively with speed", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);

    setPumpSpeed(runtime, id, 1000);
    runTicks(scheduler, 400);
    const flowLow = collect(scheduler, graph, id, "flow_rate", 100);

    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 400);
    const flowHigh = collect(scheduler, graph, id, "flow_rate", 100);

    // KSB affinity: flow_1500/flow_1000 = 1500/1000 = 1.5
    expect(median(flowHigh)).toBeGreaterThan(median(flowLow) * 1.1);
  });
});

describe("Pump: Lifecycle Degradation", () => {
  test("vibration increases through lifecycle stages", async () => {
    const healthy = await createPumpStack(SEED);
    const worn = await createPumpStack(SEED, 1, 1, 5501);
    const healthyId = getAssetId(healthy.graph);
    const wornId = getAssetId(worn.graph);
    expect(healthy.graph.getNode(healthyId)?.lifecycleStage).toBe("healthy");
    expect(worn.graph.getNode(wornId)?.lifecycleStage).not.toBe("healthy");
    setPumpSpeed(healthy.runtime, healthyId, 1500);
    setPumpSpeed(worn.runtime, wornId, 1500);
    runTicks(healthy.scheduler, 200);
    runTicks(worn.scheduler, 200);

    const vibHealthy = collect(
      healthy.scheduler,
      healthy.graph,
      healthyId,
      "vibration_baseline",
      100,
    );
    const vibAfter = collect(worn.scheduler, worn.graph, wornId, "vibration_baseline", 100);
    expect(median(vibAfter)).toBeGreaterThan(median(vibHealthy));
  });

  test("lifecycle effect ramp blends over 60 simulated seconds at stage boundary", async () => {
    const stack = await createPumpStack(SEED, 1, 1 / 1000);
    const id = getAssetId(stack.graph);
    setPumpSpeed(stack.runtime, id, 1500);
    runTicks(stack.scheduler, 200);

    let transitionTick = -1;
    let prevStage = stack.graph.getNode(id)?.lifecycleStage;
    const vibPreTransition: number[] = [];
    const vibWindow: number[] = [];

    for (let i = 0; i < 30000; i++) {
      stack.scheduler.tick();
      const stage = stack.graph.getNode(id)?.lifecycleStage;
      if (stage !== prevStage && transitionTick === -1) {
        transitionTick = i;
        prevStage = stage;
      }
      if (transitionTick === -1 && i > 200) {
        vibPreTransition.push(getVal(stack.graph, id, "vibration_baseline"));
        if (vibPreTransition.length > 30) vibPreTransition.shift();
      }
      if (transitionTick >= 0 && i >= transitionTick && i < transitionTick + 80) {
        vibWindow.push(getVal(stack.graph, id, "vibration_baseline"));
      }
      if (i >= transitionTick + 80 && transitionTick >= 0) break;
    }

    expect(transitionTick).toBeGreaterThanOrEqual(0);
    expect(vibWindow.length).toBeGreaterThanOrEqual(60);

    const bins: number[] = [];
    for (let b = 0; b < 6; b++) {
      const slice = vibWindow.slice(b * 10, (b + 1) * 10);
      bins.push(median(slice));
    }
    for (let b = 1; b < bins.length; b++) {
      expect(bins[b] ?? 0).toBeGreaterThanOrEqual((bins[b - 1] ?? 0) * 0.85);
    }
    expect(bins[bins.length - 1] ?? 0).toBeGreaterThan((bins[0] ?? 0) * 1.05);

    if (vibWindow.length >= 80) {
      const postRamp = vibWindow.slice(60, 80);
      const postStd = std(postRamp);
      const postMed = median(postRamp);
      expect(postStd / postMed).toBeLessThan(0.5);
    }
  });
});

describe("Pump: Fault Signatures", () => {
  test("bearing_wear: vibration up, temp up, flow unchanged", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    const vibBefore = collect(scheduler, graph, id, "vibration_radial", 200);
    const tempBefore = collect(scheduler, graph, id, "bearing_temperature", 200);
    const flowBefore = collect(scheduler, graph, id, "flow_rate", 200);

    triggerFault(graph, runtime, faultEngine, bus, id, "bearing_wear");

    const vibDuring = collect(scheduler, graph, id, "vibration_radial", 200);
    const tempDuring = collect(scheduler, graph, id, "bearing_temperature", 200);
    const flowDuring = collect(scheduler, graph, id, "flow_rate", 200);

    expect(median(vibDuring)).toBeGreaterThan(median(vibBefore) * 1.1);
    expect(median(tempDuring)).toBeGreaterThan(median(tempBefore));
    expect(Math.abs(median(flowDuring) - median(flowBefore)) / median(flowBefore)).toBeLessThan(
      0.1,
    );
  });

  test("cavitation: flow drops, head drops, pressure drops, current rises, vibration spikes", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    const flowBefore = collect(scheduler, graph, id, "flow_rate", 100);
    const headBefore = collect(scheduler, graph, id, "differential_head", 100);
    const pressureBefore = collect(scheduler, graph, id, "discharge_pressure", 100);
    const currentBefore = collect(scheduler, graph, id, "motor_current", 100);
    const vibBefore = collect(scheduler, graph, id, "vibration_radial", 100);

    triggerFault(graph, runtime, faultEngine, bus, id, "cavitation");

    const flowDuring: number[] = [];
    const headDuring: number[] = [];
    const pressureDuring: number[] = [];
    const currentDuring: number[] = [];
    const vibDuring: number[] = [];
    for (let i = 0; i < 150; i++) {
      scheduler.tick();
      flowDuring.push(getVal(graph, id, "flow_rate"));
      headDuring.push(getVal(graph, id, "differential_head"));
      pressureDuring.push(getVal(graph, id, "discharge_pressure"));
      currentDuring.push(getVal(graph, id, "motor_current"));
      vibDuring.push(getVal(graph, id, "vibration_radial"));
    }

    // Flow drops (multiplier 0.75 → 25% reduction)
    expect(median(flowDuring)).toBeLessThan(median(flowBefore) * 0.88);
    // Head drops (multiplier 0.80 → 20% reduction)
    expect(median(headDuring)).toBeLessThan(median(headBefore) * 0.9);
    // Discharge pressure drops (multiplier 0.85 → 15% reduction)
    expect(median(pressureDuring)).toBeLessThan(median(pressureBefore) * 0.92);
    // Motor current rises (offset +3A on ~20A baseline → ~15% increase)
    expect(median(currentDuring)).toBeGreaterThan(median(currentBefore) + 1.5);
    // Vibration spikes (spike 1.8 → radial ×1.8, from ~1.5 to ~2.7 mm/s)
    // Use max comparison since spike multiplicative effect is strongest on peaks
    expect(pct(vibDuring, 90)).toBeGreaterThan(pct(vibBefore, 50));
  });

  test("impeller_imbalance: vibration up, current up, flow unchanged", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    const vibAxBefore = collect(scheduler, graph, id, "vibration_axial", 50);
    const vibRadBefore = collect(scheduler, graph, id, "vibration_radial", 50);
    const flowBefore = collect(scheduler, graph, id, "flow_rate", 50);

    triggerFault(graph, runtime, faultEngine, bus, id, "impeller_imbalance");

    const vibAxDuring: number[] = [];
    const vibRadDuring: number[] = [];
    const currentDuring: number[] = [];
    const flowDuring: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      vibAxDuring.push(getVal(graph, id, "vibration_axial"));
      vibRadDuring.push(getVal(graph, id, "vibration_radial"));
      currentDuring.push(getVal(graph, id, "motor_current"));
      flowDuring.push(getVal(graph, id, "flow_rate"));
    }

    // Axial vibration rises (offset +1.5 mm/s on ~1.3 baseline → ~2.8 mm/s)
    expect(median(vibAxDuring)).toBeGreaterThan(median(vibAxBefore) + 0.3);
    // Radial vibration rises (offset +1.2 mm/s on ~1.5 baseline → ~2.7 mm/s)
    expect(median(vibRadDuring)).toBeGreaterThan(median(vibRadBefore) + 0.3);
    // Motor current rises (offset +2A on ~19A baseline → ~21A).
    // Model: I = 0.012×1500 + 0.03×flow + MRN. Without fault ≈ 19.3A.
    // With +2A offset ≈ 21.3A. Assert absolute band.
    expect(median(currentDuring)).toBeGreaterThan(19);
    expect(Math.abs(median(flowDuring) - median(flowBefore)) / median(flowBefore)).toBeLessThan(
      0.15,
    );
  });
});

describe("Pump: Cross-Member Relationships", () => {
  test("current correlates with speed and flow (regression guard)", async () => {
    // With the default 15 kW nameplate, the model reduces to:
    // motor_current ≈ (15 × 0.0008 × speed) + (0.03 × flow) + MRN noise
    //                = 0.012 × speed + 0.03 × flow + MRN noise
    // This is a regression guard — it verifies the model's linear wiring stays intact.
    // It does NOT claim current is physically modeled from first principles.
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    const residuals: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "speed_feedback");
      const flow = getVal(graph, id, "flow_rate");
      const current = getVal(graph, id, "motor_current");
      // Expected: 0.012×1500 + 0.03×43 ≈ 19.3A. Residual = MRN + obs noise.
      residuals.push(current - (0.012 * speed + 0.03 * flow));
    }
    expect(Math.abs(median(residuals))).toBeLessThan(3);
  });

  test("head = (discharge - suction) × 10.2 (named invariant: head-pressure)", async () => {
    // Physical invariant: differential head [m] = differential pressure [bar] × 10.2
    // This is NOT a model-wiring check — it's a physical law (1 bar ≈ 10.2 m water column).
    // The model implements this via correlated generator: factor=10.2, offset=head_offset.
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    const ratios: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const dp = getVal(graph, id, "discharge_pressure");
      const h = getVal(graph, id, "differential_head");
      const suctionP = 2.0;
      const diffP = dp - suctionP;
      if (diffP > 0.3) ratios.push(h / diffP);
    }
    // Physical: 10.2 m/bar. ±18% tolerance for observation noise on both tags.
    const med = median(ratios);
    expect(med).toBeGreaterThan(8);
    expect(med).toBeLessThan(12);
  });
});

describe("Pump: Combined Transients", () => {
  test("fault during speed ramp: cavitation onset while accelerating", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 0);
    runTicks(scheduler, 10);

    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 3);

    triggerFault(graph, runtime, faultEngine, bus, id, "cavitation");

    const flows: number[] = [];
    const speeds: number[] = [];
    for (let i = 0; i < 30; i++) {
      scheduler.tick();
      flows.push(getVal(graph, id, "flow_rate"));
      speeds.push(getVal(graph, id, "speed_feedback"));
    }

    expect(speeds[speeds.length - 1] ?? 0).toBeGreaterThan(speeds[0] ?? 0);
    // Flow should be suppressed by cavitation (×0.75) even during ramp
    // At ~1200 rpm, normal flow ≈ 34 m³/h, with cavitation ≈ 25 m³/h
    expect(median(flows)).toBeLessThan(35);
    for (const f of flows) {
      expect(f).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(f)).toBe(true);
    }
  });

  test("boundary speed: near-zero RPM produces near-zero outputs", async () => {
    const { graph, runtime, scheduler } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 60);
    runTicks(scheduler, 200);

    const flow = collect(scheduler, graph, id, "flow_rate", 100);
    const head = collect(scheduler, graph, id, "differential_head", 100);
    const current = collect(scheduler, graph, id, "motor_current", 100);

    // At 60 rpm: flow = 50×(60/1750) ≈ 1.7 m³/h, head = 30×(60/1750)² ≈ 0.035 m
    // Values should be near zero but not negative
    expect(median(flow)).toBeGreaterThanOrEqual(0);
    expect(median(flow)).toBeLessThan(5);
    expect(median(head)).toBeGreaterThanOrEqual(-1);
    expect(median(current)).toBeGreaterThanOrEqual(0);
    expect(median(current)).toBeLessThan(5);
  });

  test("bearing_wear during speed change: fault persists through ramp", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createPumpStack();
    const id = getAssetId(graph);
    setPumpSpeed(runtime, id, 1500);
    runTicks(scheduler, 600);

    triggerFault(graph, runtime, faultEngine, bus, id, "bearing_wear");
    runTicks(scheduler, 100);

    const vibAtHighSpeed = collect(scheduler, graph, id, "vibration_radial", 100);

    setPumpSpeed(runtime, id, 800);
    runTicks(scheduler, 20);
    const vibAtLowSpeed = collect(scheduler, graph, id, "vibration_radial", 100);

    expect(median(vibAtHighSpeed)).toBeGreaterThan(0.5);
    expect(median(vibAtLowSpeed)).toBeGreaterThan(0.3);
    for (const v of vibAtLowSpeed) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("Pump: Tag Realism", () => {
  test("speed_command varies between timetable cycles (not identical)", async () => {
    const stack = await createPumpStack();
    const id = getAssetId(stack.graph);

    const speeds: number[] = [];
    for (let i = 0; i < 500; i++) {
      stack.scheduler.tick();
      speeds.push(getVal(stack.graph, id, "speed_command"));
    }

    const nonZero = speeds.filter((v) => v > 100);
    expect(nonZero.length).toBeGreaterThan(100);
    const speedStd = std(nonZero);
    expect(speedStd).toBeGreaterThan(3);
  });
});

describe("Pump: flow_follow holds a constant flow around the clock", () => {
  test("flow_follow 1 delivers flow_setpoint_m3h through the 22:00 to 24:00 schedule stop", async () => {
    // rated 60 m3/h at 1750 rpm: 30 m3/h is 875 rpm. 100 s per tick crosses the whole 24 h day
    // (the daily speed_command schedule drops to 0 between 22:00 and 24:00).
    const { graph, scheduler } = await createPumpStack(SEED, 100, 1, 0, {
      rated_flow: 60,
      flow_follow: 1,
      flow_setpoint_m3h: 30,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 20);

    for (let i = 0; i < 900; i++) {
      scheduler.tick();
      expect(getVal(graph, id, "speed_feedback")).toBeGreaterThan(820);
      expect(getVal(graph, id, "speed_feedback")).toBeLessThan(930);
      expect(getVal(graph, id, "flow_rate")).toBeGreaterThan(22);
      expect(getVal(graph, id, "flow_rate")).toBeLessThan(38);
    }
  });

  test("flow_follow 0 still stops with the schedule (default behaviour)", async () => {
    const { graph, scheduler } = await createPumpStack(SEED, 100, 1, 0, { rated_flow: 60 });
    const id = getAssetId(graph);
    let stopped = false;
    for (let i = 0; i < 900; i++) {
      scheduler.tick();
      if (getVal(graph, id, "speed_feedback") < 5) stopped = true;
    }
    expect(stopped).toBe(true);
  });
});
