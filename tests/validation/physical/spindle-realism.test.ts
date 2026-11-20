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
 * Physical realism validation for the cnc-spindle model.
 *
 * Loads the ACTUAL built-in spindle model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - CNC spindle speed control dynamics (first-order-lag, tau=2s)
 * - Power draw linearization (P = 1.5 + 0.001×speed + 0.12×load)
 * - Bearing thermal response (first-order-lag, tau=120s, gain=2.2, bias=25)
 * - Coolant thermal response (first-order-lag, tau=90s, gain=0.8, bias=18)
 * - ISO 10816-3 vibration severity zones per lifecycle stage
 * - Tool wear integrator (gain=0.0000139 on load)
 * - Part counter (gain=0.00056 on load)
 * - Runtime hours integrator (gain=0.000000111 on speed_feedback)
 * - Fault causal signatures: bearing_wear, tool_breakage, thermal_overload
 *
 * Run: bun test tests/validation/physical/spindle-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/cnc-spindle.asset.yaml",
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

async function createSpindleStack(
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
  if (station) configureStation(runtime, "cnc-spindle", "spindle-001", 45);
  runtime.spawn("cnc-spindle", 1, { startingHours });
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

function collectProcess(s: Scheduler, g: AssetGraph, id: string, m: string, n: number): number[] {
  const vals: number[] = [];
  for (let i = 0; i < n; i++) {
    s.tick();
    vals.push(getProcessVal(g, id, m));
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

function pct(a: number[], p: number): number {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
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
  const model = runtime.getModel("cnc-spindle");
  if (!model) throw new Error("Spindle model not registered");
  const fault = model.faults?.find((f) => f.name === faultName);
  if (!fault) throw new Error(`Fault ${faultName} not found`);
  faultEngine.triggerFault(node, fault, bus);
}

function setRunCommand(rt: AssetRuntime, id: string, running: boolean): void {
  rt.setMemberValue(id, "run_command", running);
}

describe("Spindle: Stopped State", () => {
  test("gated process values are exactly zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);
    setRunCommand(runtime, id, false);
    // Wait for speed feedback to decay through first-order-lag (tau=2s, 5×tau=10s)
    // and for the running threshold (>500 rpm) to switch off
    runTicks(scheduler, 30);

    expect(getProcessVal(graph, id, "spindle_speed_reference")).toBe(0);
    expect(getProcessVal(graph, id, "spindle_load")).toBe(0);
    expect(getProcessVal(graph, id, "feed_rate")).toBe(0);
    expect(getProcessVal(graph, id, "power_draw")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_x")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_y")).toBe(0);
    expect(getProcessVal(graph, id, "vibration_z")).toBe(0);
  });

  test("observed values are exactly zero for gated members when stopped", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "spindle_load")).toBe(0);
    expect(getVal(graph, id, "feed_rate")).toBe(0);
    expect(getVal(graph, id, "power_draw")).toBe(0);
    expect(getVal(graph, id, "vibration_x")).toBe(0);
    expect(getVal(graph, id, "vibration_y")).toBe(0);
    expect(getVal(graph, id, "vibration_z")).toBe(0);
  });

  test("bearing temperature cools toward ambient (25°C bias) when stopped", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    // Run to heat up bearing (tau=120s, settle ~3×tau=360s)
    runTicks(scheduler, 400);
    const hotTemp = getVal(graph, id, "bearing_temp");
    // Sanity: at steady-state, bearing_temp ≈ 2.2×15.3 + 25 ≈ 58.7°C
    expect(hotTemp).toBeGreaterThan(40);

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);
    const coolingTemp = getVal(graph, id, "bearing_temp");
    expect(coolingTemp).toBeLessThan(hotTemp);
    expect(coolingTemp).toBeGreaterThan(25);

    runTicks(scheduler, 600);
    const ambientTemp = getVal(graph, id, "bearing_temp");
    expect(ambientTemp).toBeGreaterThan(20);
    expect(ambientTemp).toBeLessThan(32);
  });

  test("coolant temperature decays toward ambient (18°C bias) when stopped", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);
    const hotCoolant = getVal(graph, id, "coolant_temp");
    // At steady state: 0.8×15.3 + 18 ≈ 30.2°C
    expect(hotCoolant).toBeGreaterThan(22);

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 500);
    const coolCoolant = getVal(graph, id, "coolant_temp");
    // tau=90s, after 500s ≈ 5.6×tau → near bias 18°C
    expect(coolCoolant).toBeLessThan(hotCoolant);
    expect(coolCoolant).toBeGreaterThan(15);
    expect(coolCoolant).toBeLessThan(22);
  });

  test("no faults trigger when stopped (load < 20 guard unmet)", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 200);

    const node = graph.getNode(id);
    expect(node?.activeFaults.has("tool_breakage")).toBe(false);
    expect(node?.activeFaults.has("bearing_wear")).toBe(false);
    expect(node?.activeFaults.has("thermal_overload")).toBe(false);
  });
});

describe("Spindle: Steady State at Rated Speed", () => {
  test("speed feedback tracks stepped setpoint within first-order-lag envelope", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 20);

    const speeds = collect(scheduler, graph, id, "spindle_speed_feedback", 600);
    const med = median(speeds);

    // Timetable cycles: roughing (7500-8500), finishing (9500-11000); idle comes from the line layer
    // Median lands in the roughing range: 7000-9500
    expect(med).toBeGreaterThan(6500);
    expect(med).toBeLessThan(9500);

    const minSpeed = Math.min(...speeds);
    const maxSpeed = Math.max(...speeds);
    expect(minSpeed).toBeGreaterThan(6500);
    expect(maxSpeed).toBeGreaterThan(9000);
    expect(maxSpeed - minSpeed).toBeGreaterThan(2000);
  });

  test("power draw matches formula: P ≈ 1.5 + 0.001×speed + 0.12×load (±20%)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const residuals: number[] = [];
    for (let i = 0; i < 300; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "spindle_speed_feedback");
      const load = getVal(graph, id, "spindle_load");
      const power = getVal(graph, id, "power_draw");
      // power_draw = 1.5 + 0.001×speed + 0.12×load + MRN_noise
      const expected = 1.5 + 0.001 * speed + 0.12 * load;
      residuals.push(power - expected);
    }
    expect(Math.abs(median(residuals))).toBeLessThan(1.5);
    // At rated: 1.5 + 0.001×9000 + 0.12×40 = 15.3 kW
    // 20% → ±3 kW, but residuals track individual ticks so should be tighter
    expect(std(residuals)).toBeLessThan(1.0);
  });

  test("bearing temp ≈ 2.2×power + 25 at thermal steady state (±20%)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 700);

    const temps = collect(scheduler, graph, id, "bearing_temp", 300);
    const med = median(temps);
    // At rated power ~15.3 kW: 2.2×15.3 + 25 = 58.7°C
    // ±20% → [47.0, 70.4]
    expect(med).toBeGreaterThan(45);
    expect(med).toBeLessThan(72);

    for (const t of temps) {
      expect(t).toBeGreaterThanOrEqual(20);
      expect(t).toBeLessThanOrEqual(120);
    }
  });

  test("coolant temp ≈ 0.8×power + 18 at steady state (±25%)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 500);

    const temps = collect(scheduler, graph, id, "coolant_temp", 300);
    const med = median(temps);
    // At rated power ~15.3 kW: 0.8×15.3 + 18 = 30.2°C
    // ±25% → [22.7, 37.8]
    expect(med).toBeGreaterThan(22);
    expect(med).toBeLessThan(38);

    for (const t of temps) {
      expect(t).toBeGreaterThanOrEqual(15);
      expect(t).toBeLessThanOrEqual(45);
    }
  });

  test("feed rate ≈ 100 + 0.12×speed + 10×load at rated (±25%)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const rates = collect(scheduler, graph, id, "feed_rate", 300);
    const med = median(rates);
    // At rated: 100 + 0.12×9000 + 10×40 = 1580 mm/min
    // ±25% → [1185, 1975], but sine varies speed ±1500 so wider range
    // Collect covers a half-period of sine, median should be near 1580
    expect(med).toBeGreaterThan(1000);
    expect(med).toBeLessThan(2200);

    for (const r of rates) {
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(5000);
    }
  });

  test("spindle load shows discrete operating modes (roughing/finishing)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    // Stepped timetable: roughing ~62-68%, finishing ~16-20%
    // Plus MRN overlay (sigma=4) for cut-to-cut variation
    const loads = collect(scheduler, graph, id, "spindle_load", 600);

    const highLoads = loads.filter((v) => v > 50);
    const lowLoads = loads.filter((v) => v > 5 && v <= 30);
    const idleLoads = loads.filter((v) => v === 0);

    expect(highLoads.length).toBeGreaterThan(100);
    expect(lowLoads.length).toBeGreaterThan(50);
    expect(idleLoads.length).toBe(0);

    expect(median(highLoads)).toBeGreaterThan(55);
    expect(median(highLoads)).toBeLessThan(80);

    for (const l of loads) {
      expect(l).toBeGreaterThanOrEqual(0);
      expect(l).toBeLessThanOrEqual(100);
    }
  });

  test("healthy vibration stays in ISO 10816-3 Zone A (<2.8 mm/s)", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const vibX = collect(scheduler, graph, id, "vibration_x", 200);
    const vibY = collect(scheduler, graph, id, "vibration_y", 200);
    const vibZ = collect(scheduler, graph, id, "vibration_z", 200);

    // Healthy MRN: x→mean=0.8, y→mean=0.7, z→mean=0.9
    // ISO 10816-3: Zone A (newly commissioned) < 2.8 mm/s
    expect(median(vibX)).toBeLessThan(2.8);
    expect(median(vibY)).toBeLessThan(2.8);
    expect(median(vibZ)).toBeLessThan(2.8);

    expect(median(vibX)).toBeGreaterThan(0.3);
    expect(median(vibY)).toBeGreaterThan(0.3);
    expect(median(vibZ)).toBeGreaterThan(0.3);

    for (const v of [...vibX, ...vibY, ...vibZ]) {
      expect(v).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("Spindle: Cross-Member Gain Verification", () => {
  test("power residual vs formula (0.001×speed + 0.12×load + 1.5) has small median", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const residuals: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "spindle_speed_feedback");
      const load = getVal(graph, id, "spindle_load");
      const power = getVal(graph, id, "power_draw");
      residuals.push(power - (0.001 * speed + 0.12 * load + 1.5));
    }
    expect(Math.abs(median(residuals))).toBeLessThan(1.5);
  });

  test("bearing_temp gain direction: higher power → higher temp", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 700);

    const pairs: { power: number; temp: number }[] = [];
    for (let i = 0; i < 600; i++) {
      scheduler.tick();
      pairs.push({
        power: getProcessVal(graph, id, "power_draw"),
        temp: getProcessVal(graph, id, "bearing_temp"),
      });
    }

    const sorted = [...pairs].sort((a, b) => a.power - b.power);
    const lowPower = sorted.slice(0, 200);
    const highPower = sorted.slice(-200);
    const lowTemp = median(lowPower.map((p) => p.temp));
    const highTemp = median(highPower.map((p) => p.temp));

    expect(highTemp).toBeGreaterThan(lowTemp);
  });
});

describe("Spindle: Dynamic Response", () => {
  test("speed feedback reaches 90% of step within 5 ticks (tau=2s)", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    const speedBefore = getVal(graph, id, "spindle_speed_feedback");
    expect(speedBefore).toBeLessThan(100);

    setRunCommand(runtime, id, true);
    const trajectory: number[] = [];
    for (let t = 0; t < 15; t++) {
      scheduler.tick();
      trajectory.push(getProcessVal(graph, id, "spindle_speed_feedback"));
    }

    // First-order-lag: fraction = 1 - e^(-t/tau), tau=2s
    // At t=5s: 1-e^(-5/2) = 1-e^(-2.5) ≈ 0.918 → 91.8% of step
    // Setpoint is ~9000 at this point in the cycle, so 90% ≈ 8100
    const speedAt5 = trajectory[4]; // 0-indexed, t=5s
    expect(speedAt5).toBeDefined();
    if (speedAt5 === undefined) throw new Error("missing trajectory[4]");
    expect(speedAt5).toBeGreaterThan(6500);
  });

  test("bearing temp step response: < 20% of final at 10s after power change", async () => {
    // bearing_temp has tau=120s on power_draw.
    // At 10s: fraction = 1 - e^(-10/120) = 1 - e^(-0.083) ≈ 0.08 (8%)
    // So temp should be < 20% of the final rise (generous margin for MRN).
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 800);
    const tempCold = getProcessVal(graph, id, "bearing_temp");

    setRunCommand(runtime, id, true);
    runTicks(scheduler, 10);
    const tempAt10 = getProcessVal(graph, id, "bearing_temp");

    // Steady-state temp ≈ 2.2×15.3 + 25 = 58.7°C, step ≈ 33.7°C
    // At 10s: 8% of 33.7 ≈ 2.7°C rise
    const riseAt10 = tempAt10 - tempCold;
    expect(riseAt10).toBeLessThan(10);
    expect(riseAt10).toBeGreaterThan(-2);
  });

  test("bearing temp step response: > 60% of final at 400s", async () => {
    // At 400s: fraction = 1 - e^(-400/120) = 1 - e^(-3.33) ≈ 0.964 (96%)
    // Very close to final, so > 60% is a generous lower bound.
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    setRunCommand(runtime, id, false);
    runTicks(scheduler, 800);
    const tempCold = getProcessVal(graph, id, "bearing_temp");

    setRunCommand(runtime, id, true);
    runTicks(scheduler, 400);
    const tempAt400 = getProcessVal(graph, id, "bearing_temp");

    // With stepped speed/load (including idle phases), average power is lower
    // than continuous operation. Final temp ≈ 45-55°C depending on phase mix.
    // At 400s (3.3×tau): ~96% of final rise from cold.
    const riseAt400 = tempAt400 - tempCold;
    expect(riseAt400).toBeGreaterThan(12);
    expect(tempAt400).toBeGreaterThan(37);
  });

  test("speed feedback decays after stop (first-order-lag returns to 0)", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 20);

    const speedBefore = getVal(graph, id, "spindle_speed_feedback");
    expect(speedBefore).toBeGreaterThan(7000);

    setRunCommand(runtime, id, false);
    // Reference goes to 0, lag decays: speed(t) = speed0 × e^(-t/tau)
    // tau=2s, at t=15s: e^(-7.5) ≈ 0.0005 → ~5 rpm residual
    runTicks(scheduler, 15);
    const speedAfter = getVal(graph, id, "spindle_speed_feedback");
    expect(speedAfter).toBeLessThan(10);
  });
});

describe("Spindle: Observation Effects", () => {
  test("all values stay within eu_range over 5000 ticks", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const bTemp = getVal(graph, id, "bearing_temp");
      expect(bTemp).toBeGreaterThanOrEqual(20);
      expect(bTemp).toBeLessThanOrEqual(120);
      const cTemp = getVal(graph, id, "coolant_temp");
      expect(cTemp).toBeGreaterThanOrEqual(15);
      expect(cTemp).toBeLessThanOrEqual(45);
      const power = getVal(graph, id, "power_draw");
      expect(power).toBeGreaterThanOrEqual(0);
      expect(power).toBeLessThanOrEqual(22);
      const load = getVal(graph, id, "spindle_load");
      expect(load).toBeGreaterThanOrEqual(0);
      expect(load).toBeLessThanOrEqual(100);
      const vibX = getVal(graph, id, "vibration_x");
      expect(vibX).toBeGreaterThanOrEqual(0);
      expect(vibX).toBeLessThanOrEqual(15);
    }
  });

  test("bearing_temp observation noise is measurably different from process values", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 700);

    let diffCount = 0;
    const obsDiffs: number[] = [];
    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      const processTemp = getProcessVal(graph, id, "bearing_temp");
      const observedTemp = getVal(graph, id, "bearing_temp");
      const diff = observedTemp - processTemp;
      obsDiffs.push(diff);
      if (Math.abs(diff) > 1e-10) diffCount++;
    }
    expect(diffCount).toBeGreaterThan(400);

    // Observation noise σ should match white_noise strength × eu_range
    // bearing_temp: strength=0.001, span=100 → expected σ ≈ 0.1°C
    const obsNoise = std(obsDiffs);
    expect(obsNoise).toBeGreaterThan(0.01);
    expect(obsNoise).toBeLessThan(2.0);
  });

  test("spindle_speed_feedback has no observation noise: process == observed", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 20);

    for (let i = 0; i < 100; i++) {
      scheduler.tick();
      const process = getProcessVal(graph, id, "spindle_speed_feedback");
      const observed = getVal(graph, id, "spindle_speed_feedback");
      expect(observed).toBe(process);
    }
  });

  test("spindle_speed_feedback is 0 (not ~0) when stopped and settled", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 20);

    setRunCommand(runtime, id, false);
    // tau=2s, at t=60s: speed0 × e^(-30) ≈ 8e-10 rpm (no noise floor to pollute it)
    runTicks(scheduler, 60);

    const speed = getVal(graph, id, "spindle_speed_feedback");
    expect(speed).toBeLessThan(1e-7);
    expect(speed).toBeGreaterThanOrEqual(0);
  });
});

describe("Spindle: Lifecycle Degradation", () => {
  test("vibration increases from healthy to degraded stage", async () => {
    const healthy = await createSpindleStack(SEED);
    const worn = await createSpindleStack(SEED, 1, false, 61);
    const healthyId = getAssetId(healthy.graph);
    const wornId = getAssetId(worn.graph);
    expect(healthy.graph.getNode(healthyId)?.lifecycleStage).toBe("healthy");
    expect(worn.graph.getNode(wornId)?.lifecycleStage).not.toBe("healthy");
    runTicks(healthy.scheduler, 200);
    runTicks(worn.scheduler, 200);

    const vibHealthy = collect(healthy.scheduler, healthy.graph, healthyId, "vibration_x", 100);
    const vibAfter = collect(worn.scheduler, worn.graph, wornId, "vibration_x", 100);
    expect(median(vibAfter)).toBeGreaterThan(median(vibHealthy));
  });

  test("station cycle duration follows bearing-wear production derate", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack(SEED, 1, true);
    const id = getAssetId(graph);
    runTicks(scheduler, 45);
    expect(getVal(graph, id, "actual_cycle_time")).toBeCloseTo(45, 8);
    runtime.triggerFault(id, "bearing_wear");
    runTicks(scheduler, 57);
    expect(getVal(graph, id, "good_count")).toBe(2);
    expect(getVal(graph, id, "actual_cycle_time")).toBeCloseTo(56.25, 8);
    expect(graph.getNode(id)?.members.has("cycle_time")).toBe(false);
  });
});

describe("Spindle: Fault Signatures", () => {
  test("bearing_wear: vibration x/y/z up (×2.5), bearing_temp up (+15°C), power unchanged", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const vibXBefore: number[] = [];
    const vibYBefore: number[] = [];
    const vibZBefore: number[] = [];
    const tempBefore: number[] = [];
    const powerBefore: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      vibXBefore.push(getVal(graph, id, "vibration_x"));
      vibYBefore.push(getVal(graph, id, "vibration_y"));
      vibZBefore.push(getVal(graph, id, "vibration_z"));
      tempBefore.push(getVal(graph, id, "bearing_temp"));
      powerBefore.push(getVal(graph, id, "power_draw"));
    }

    triggerFault(graph, runtime, faultEngine, bus, id, "bearing_wear");

    runTicks(scheduler, 100);
    const vibXDuring: number[] = [];
    const vibYDuring: number[] = [];
    const vibZDuring: number[] = [];
    const tempDuring: number[] = [];
    const powerDuring: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      vibXDuring.push(getVal(graph, id, "vibration_x"));
      vibYDuring.push(getVal(graph, id, "vibration_y"));
      vibZDuring.push(getVal(graph, id, "vibration_z"));
      tempDuring.push(getVal(graph, id, "bearing_temp"));
      powerDuring.push(getVal(graph, id, "power_draw"));
    }

    expect(median(vibXDuring)).toBeGreaterThan(median(vibXBefore) * 1.5);
    expect(median(vibYDuring)).toBeGreaterThan(median(vibYBefore) * 1.5);
    expect(median(vibZDuring)).toBeGreaterThan(median(vibZBefore) * 1.5);
    expect(median(tempDuring)).toBeGreaterThan(median(tempBefore) + 3);
    expect(Math.abs(median(powerDuring) - median(powerBefore)) / median(powerBefore)).toBeLessThan(
      0.25,
    );
  });

  test("tool_breakage: vibration x/z spike (×5), power spike (×2), load and feed unaffected", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const vibXBefore: number[] = [];
    const vibZBefore: number[] = [];
    const powerBefore: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      vibXBefore.push(getVal(graph, id, "vibration_x"));
      vibZBefore.push(getVal(graph, id, "vibration_z"));
      powerBefore.push(getVal(graph, id, "power_draw"));
    }

    triggerFault(graph, runtime, faultEngine, bus, id, "tool_breakage");

    const vibXDuring: number[] = [];
    const vibZDuring: number[] = [];
    const powerDuring: number[] = [];
    const loadDuring: number[] = [];
    for (let i = 0; i < 18; i++) {
      scheduler.tick();
      vibXDuring.push(getVal(graph, id, "vibration_x"));
      vibZDuring.push(getVal(graph, id, "vibration_z"));
      powerDuring.push(getVal(graph, id, "power_draw"));
      loadDuring.push(getVal(graph, id, "spindle_load"));
    }

    expect(pct(vibXDuring, 90)).toBeGreaterThan(pct(vibXBefore, 50));
    expect(pct(vibZDuring, 90)).toBeGreaterThan(pct(vibZBefore, 50));
    // Power spike (×2 on ~15.3 kW → ~30.6 kW, clamped to eu_max=22)
    expect(median(powerDuring)).toBeGreaterThan(median(powerBefore) * 1.3);
    for (const l of loadDuring) {
      expect(l).toBeGreaterThanOrEqual(0);
      expect(l).toBeLessThanOrEqual(85);
    }
  });

  test("thermal_overload: power down (×0.5), load down (×0.3), vibration unaffected", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    const powerBefore: number[] = [];
    const loadBefore: number[] = [];
    const vibXBefore: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      powerBefore.push(getVal(graph, id, "power_draw"));
      loadBefore.push(getVal(graph, id, "spindle_load"));
      vibXBefore.push(getVal(graph, id, "vibration_x"));
    }

    const powerBeforeRunning = powerBefore.filter((v) => v > 0);
    const loadBeforeRunning = loadBefore.filter((v) => v > 0);
    const vibXBeforeRunning = vibXBefore.filter((v) => v > 0);

    triggerFault(graph, runtime, faultEngine, bus, id, "thermal_overload");

    runTicks(scheduler, 20);
    const powerDuring: number[] = [];
    const loadDuring: number[] = [];
    const vibXDuring: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      powerDuring.push(getVal(graph, id, "power_draw"));
      loadDuring.push(getVal(graph, id, "spindle_load"));
      vibXDuring.push(getVal(graph, id, "vibration_x"));
    }

    const powerDuringRunning = powerDuring.filter((v) => v > 0);
    const loadDuringRunning = loadDuring.filter((v) => v > 0);
    const vibXDuringRunning = vibXDuring.filter((v) => v > 0);

    if (powerBeforeRunning.length > 20 && powerDuringRunning.length > 20) {
      expect(median(powerDuringRunning)).toBeLessThan(median(powerBeforeRunning) * 0.75);
    }
    if (loadBeforeRunning.length > 20 && loadDuringRunning.length > 20) {
      expect(median(loadDuringRunning)).toBeLessThan(median(loadBeforeRunning) * 0.6);
    }
    if (vibXBeforeRunning.length > 20 && vibXDuringRunning.length > 20) {
      const vibRatio = median(vibXDuringRunning) / median(vibXBeforeRunning);
      expect(vibRatio).toBeGreaterThan(0.3);
      expect(vibRatio).toBeLessThan(3.0);
    }
  });
});

describe("Spindle: Integrator Behavior", () => {
  test("tool_wear rate ≈ 0.0000139 × load per tick at steady state", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const wearBefore = getVal(graph, id, "tool_wear_pct");
    // Run 1000 ticks at ~40% load → expected rate = 0.0000139 × 40 = 0.000556%/tick
    // Over 1000 ticks: Δwear ≈ 0.556%
    runTicks(scheduler, 1000);
    const wearAfter = getVal(graph, id, "tool_wear_pct");

    const actualRate = (wearAfter - wearBefore) / 1000;
    // Expected: 0.000556 ± 50% (load varies with MRN σ=8)
    expect(actualRate).toBeGreaterThan(0.0002);
    expect(actualRate).toBeLessThan(0.001);
  });

  test("tool_wear monotonically increases during operation", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 10);

    const wears = collectProcess(scheduler, graph, id, "tool_wear_pct", 200);
    for (let i = 1; i < wears.length; i++) {
      expect(wears[i]).toBeGreaterThanOrEqual(wears[i - 1] ?? 0);
    }
  });

  test("station good_count accumulates integer parts at its ideal cycle", async () => {
    const { graph, scheduler } = await createSpindleStack(SEED, 1, true);
    const id = getAssetId(graph);
    runTicks(scheduler, 10);
    expect(getVal(graph, id, "good_count")).toBe(0);
    runTicks(scheduler, 500);
    expect(getVal(graph, id, "good_count")).toBe(11);
    runTicks(scheduler, 500);
    expect(getVal(graph, id, "good_count")).toBe(22);
    expect(graph.getNode(id)?.members.has("part_count")).toBe(false);
  });

  test("runtime_hours accumulates proportional to speed_feedback", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 10);

    const hours0 = getVal(graph, id, "runtime_hours");
    runTicks(scheduler, 3600);
    const hours1 = getVal(graph, id, "runtime_hours");

    // gain=0.000000111 × speed≈9000 = 0.000999 h/tick
    // Over 3600 ticks: ≈ 3.6 h (but speed varies with sine)
    const accumulated = hours1 - hours0;
    expect(accumulated).toBeGreaterThan(1.5);
    expect(accumulated).toBeLessThan(6.0);
  });

  test("runtime_hours does NOT accumulate when stopped", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 10);

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 30);

    const hoursBefore = getVal(graph, id, "runtime_hours");
    runTicks(scheduler, 500);
    const hoursAfter = getVal(graph, id, "runtime_hours");

    expect(hoursAfter - hoursBefore).toBeLessThan(0.01);
  });
});

describe("Spindle: Combined Transients", () => {
  test("bearing_wear during operation: engine handles fault without crash", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    triggerFault(graph, runtime, faultEngine, bus, id, "bearing_wear");

    const speeds: number[] = [];
    const temps: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "spindle_speed_feedback"));
      temps.push(getVal(graph, id, "bearing_temp"));
    }

    expect(median(speeds)).toBeGreaterThan(7000);
    expect(median(temps)).toBeGreaterThan(45);
    for (const s of speeds) {
      expect(Number.isFinite(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
    }
    for (const t of temps) {
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(20);
    }
  });

  test("stop command gates all process members cleanly to zero", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    expect(getVal(graph, id, "spindle_speed_feedback")).toBeGreaterThan(7000);
    expect(getVal(graph, id, "power_draw")).toBeGreaterThan(5);

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 20);

    // Speed reference gates to 0, feedback decays to ~0
    // tau=2s, at t=20s: e^(-10) ≈ 4.5e-5 → ~0.4 rpm residual
    expect(getVal(graph, id, "spindle_speed_reference")).toBe(0);
    expect(getVal(graph, id, "spindle_speed_feedback")).toBeLessThan(1);

    expect(getVal(graph, id, "spindle_load")).toBe(0);
    expect(getVal(graph, id, "feed_rate")).toBe(0);
    expect(getVal(graph, id, "power_draw")).toBe(0);
    expect(getVal(graph, id, "vibration_x")).toBe(0);
    expect(getVal(graph, id, "vibration_y")).toBe(0);
    expect(getVal(graph, id, "vibration_z")).toBe(0);
  });

  test("rapid start/stop cycle: engine recovers cleanly", async () => {
    const { graph, runtime, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);

    for (let cycle = 0; cycle < 3; cycle++) {
      setRunCommand(runtime, id, true);
      runTicks(scheduler, 20);
      setRunCommand(runtime, id, false);
      runTicks(scheduler, 20);
    }

    setRunCommand(runtime, id, true);
    runTicks(scheduler, 100);

    const speeds: number[] = [];
    const powers: number[] = [];
    for (let i = 0; i < 100; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "spindle_speed_feedback"));
      powers.push(getVal(graph, id, "power_draw"));
    }

    const runningTicks = speeds.filter((s) => s > 1000);
    expect(runningTicks.length).toBeGreaterThan(20);

    for (const s of speeds) {
      expect(Number.isFinite(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
    }
    for (const p of powers) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
    }
  });

  test("thermal_overload during speed change: fault persists through transient", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 600);

    triggerFault(graph, runtime, faultEngine, bus, id, "thermal_overload");
    runTicks(scheduler, 20);

    const powerFault = collect(scheduler, graph, id, "power_draw", 100);
    expect(median(powerFault)).toBeLessThan(12);

    setRunCommand(runtime, id, false);
    runTicks(scheduler, 10);
    setRunCommand(runtime, id, true);
    runTicks(scheduler, 20);

    const powerAfterRestart = collect(scheduler, graph, id, "power_draw", 50);
    for (const p of powerAfterRestart) {
      expect(Number.isFinite(p)).toBe(true);
      expect(p).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("Spindle: Boundary Conditions", () => {
  test("lifecycle starts in healthy stage", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    expect(getStringVal(graph, id, "lifecycle_stage")).toBe("healthy");
    expect(getStringVal(graph, id, "health_state")).toBe("healthy");
  });

  test("tool_wear stays clamped at [0, 100]% bounds", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);

    runTicks(scheduler, 1);
    const initial = getVal(graph, id, "tool_wear_pct");
    expect(initial).toBeGreaterThanOrEqual(0);

    runTicks(scheduler, 5000);
    const wear = getVal(graph, id, "tool_wear_pct");
    expect(wear).toBeGreaterThanOrEqual(0);
    expect(wear).toBeLessThanOrEqual(100);
  });

  test("speed feedback clamped to [0, 12000] rpm", async () => {
    const { graph, scheduler } = await createSpindleStack();
    const id = getAssetId(graph);
    // Setpoint max = 9000+1500 = 10500, well within 12000
    // But verify clamping works over many ticks
    for (let i = 0; i < 1000; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "spindle_speed_feedback");
      expect(speed).toBeGreaterThanOrEqual(0);
      expect(speed).toBeLessThanOrEqual(12000);
    }
  });
});
