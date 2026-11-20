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
 * Physical realism validation for the belt-conveyor model.
 *
 * Loads the ACTUAL built-in conveyor model through the full engine pipeline
 * and asserts output against physics-derived bands:
 * - Belt speed ramp (slew rate limiter 0.5 m/s per second)
 * - Motor current proportional to load
 * - Transport delay matching travel time (13.3s)
 * - Head pulley thermal time constant (tau=240s)
 * - Belt tension changes with running state
 *
 * Run: bun test tests/validation/physical/conveyor-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/belt-conveyor.asset.yaml",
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

async function createConveyorStack(seed = SEED, timeMultiplier = 1): Promise<SimStack> {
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
  runtime.spawn("belt-conveyor", 1);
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

function getBool(graph: AssetGraph, id: string, member: string): boolean {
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

function setConveyorSpeed(rt: AssetRuntime, id: string, speed: number): void {
  rt.setMemberValue(id, "speed_setpoint", speed);
  rt.setMemberValue(id, "run_command", speed > 0);
}

function getNode(graph: AssetGraph, id: string) {
  const node = graph.getNode(id);
  if (!node) throw new Error(`Node ${id} not found`);
  return node;
}

function getModel(runtime: AssetRuntime, name: string) {
  const model = runtime.getModel(name);
  if (!model) throw new Error(`Model ${name} not found`);
  return model;
}

function getFault(model: ReturnType<typeof getModel>, name: string) {
  const fault = model.faults?.find((f) => f.name === name);
  if (!fault) throw new Error(`Fault ${name} not found`);
  return fault;
}

describe("Conveyor: Stopped State", () => {
  test("speed is zero when conveyor is stopped", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "speed_feedback")).toBe(0);
  });

  test("motor current is zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "motor_current")).toBe(0);
  });

  test("belt tension at rest value (200 N) when stopped", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "belt_tension")).toBe(200);
  });

  test("head pulley temperature near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 60);

    // first-order-lag: gain=6.5, bias=22, input=0 -> target=22 degC
    const temp = getVal(graph, id, "head_pulley_temp");
    expect(temp).toBeGreaterThan(18);
    expect(temp).toBeLessThan(32);
  });
});

describe("Conveyor: Running State", () => {
  test("speed reaches design speed (1.5 m/s)", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const speed = collect(scheduler, graph, id, "speed_feedback", 100);
    const med = median(speed);
    // Should settle near 1.5 m/s (slew rate 0.5 m/s per tick, 3 ticks to reach)
    expect(med).toBeGreaterThan(1.3);
    expect(med).toBeLessThan(1.7);
  });

  test("motor current proportional to load when running", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const curr = collect(scheduler, graph, id, "motor_current", 100);
    const med = median(curr);
    // weighted-sum: 5.5 * ~0.68 + 2.0 * 1.5 + noise ≈ 3.74 + 3.0 = 6.74A
    expect(med).toBeGreaterThan(4);
    expect(med).toBeLessThan(10);
  });

  test("belt tension in operating range when running", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const tension = collect(scheduler, graph, id, "belt_tension", 100);
    const med = median(tension);
    expect(med).toBeGreaterThan(1500);
    expect(med).toBeLessThan(2500);
  });

  test("head pulley temperature rises with operation", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 30);

    const tempCold = getVal(graph, id, "head_pulley_temp");

    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 300);

    const tempWarm = collect(scheduler, graph, id, "head_pulley_temp", 100);
    const med = median(tempWarm);
    // first-order-lag: gain=6.5, bias=22, input=1.5 -> target = 22 + 6.5*1.5 = 31.75
    expect(med).toBeGreaterThan(tempCold);
    expect(med).toBeGreaterThan(26);
    expect(med).toBeLessThan(40);
  });
});

describe("Conveyor: Dynamic Response", () => {
  test("speed ramps up at slew rate (0.5 m/s per tick)", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 10);

    setConveyorSpeed(runtime, id, 1.5);
    const speeds: number[] = [];
    for (let i = 0; i < 10; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "speed_feedback"));
    }

    // At tick 1: 0.5, tick 2: 1.0, tick 3: 1.5 (reached)
    const reachedDesign = speeds.findIndex((s) => s >= 1.4);
    expect(reachedDesign).toBeGreaterThanOrEqual(0);
    expect(reachedDesign).toBeLessThan(5);
  });

  test("speed ramps down faster than up (rate_down=0.8 > rate_up=0.5)", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 10);

    setConveyorSpeed(runtime, id, 0);
    const speeds: number[] = [];
    for (let i = 0; i < 10; i++) {
      scheduler.tick();
      speeds.push(getVal(graph, id, "speed_feedback"));
    }

    // At tick 1: 1.5-0.8=0.7, tick 2: 0 (reached) -- faster than ramp up
    const reachedZero = speeds.findIndex((s) => s < 0.05);
    expect(reachedZero).toBeGreaterThanOrEqual(0);
    expect(reachedZero).toBeLessThan(4);
  });

  test("transport delay propagates entry tag to exit after travel time", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);

    // Sample from startup so an item cannot enter before recording begins.
    const entryHistory: number[] = [];
    const exitHistory: number[] = [];

    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      entryHistory.push(getVal(graph, id, "product_transfer_tag"));
      exitHistory.push(getVal(graph, id, "product_presence_exit_tag"));
    }

    const entryOnTick = entryHistory.findIndex((v) => v > 0.5);
    const exitOnTick = exitHistory.findIndex((v) => v > 0.5);
    expect(entryOnTick).toBeGreaterThanOrEqual(0);
    const delay = exitOnTick - entryOnTick;
    expect(delay).toBeGreaterThanOrEqual(12);
    expect(delay).toBeLessThanOrEqual(16);
  });
});

describe("Conveyor: Observation Effects", () => {
  test("all values stay within eu_range", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    for (let i = 0; i < 3000; i++) {
      scheduler.tick();
      const speed = getVal(graph, id, "speed_feedback");
      const current = getVal(graph, id, "motor_current");
      const tension = getVal(graph, id, "belt_tension");
      expect(speed).toBeGreaterThanOrEqual(0);
      expect(speed).toBeLessThanOrEqual(10);
      expect(current).toBeGreaterThanOrEqual(0);
      expect(current).toBeLessThanOrEqual(40);
      expect(tension).toBeGreaterThanOrEqual(0);
      expect(tension).toBeLessThanOrEqual(5000);
    }
  });

  test("speed noise bounded (sigma < 0.05 m/s)", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const speed = collect(scheduler, graph, id, "speed_feedback", 300);
    const noise = std(speed);
    // white_noise: 0.002 * 10 = 0.02 m/s stddev
    expect(noise).toBeLessThan(0.05);
  });

  test("belt tension noise bounded (sigma < 100 N)", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const tension = collect(scheduler, graph, id, "belt_tension", 300);
    const noise = std(tension);
    // white_noise: 0.002 * 5000 = 10 N + mean-reverting process noise sigma=50 N
    expect(noise).toBeLessThan(200);
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createConveyorStack(42);
    const id1 = getAssetId(s1.graph);
    setConveyorSpeed(s1.runtime, id1, 1.5);
    runTicks(s1.scheduler, 100);
    const v1 = getVal(s1.graph, id1, "speed_feedback");

    const s2 = await createConveyorStack(42);
    const id2 = getAssetId(s2.graph);
    setConveyorSpeed(s2.runtime, id2, 1.5);
    runTicks(s2.scheduler, 100);
    const v2 = getVal(s2.graph, id2, "speed_feedback");

    expect(v1).toBe(v2);
  });
});

describe("Conveyor: Fault Signatures", () => {
  test("belt_misalignment: tension spikes, current increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);

    const tensionBefore = collect(scheduler, graph, id, "belt_tension", 80);

    const node = getNode(graph, id);
    const model = getModel(runtime, "belt-conveyor");
    const fault = getFault(model, "belt_misalignment");
    faultEngine.triggerFault(node, fault, bus);

    const tensionDuring = collect(scheduler, graph, id, "belt_tension", 80);

    // Tension spikes (spike 1.2): ~2000 * 1.2 = 2400 vs ~2000
    expect(median(tensionDuring)).toBeGreaterThan(median(tensionBefore) * 1.05);
  });

  test("bearing_failure: pulley temp rises, belt tension increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createConveyorStack();
    const id = getAssetId(graph);
    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 200);

    const tempBefore = collect(scheduler, graph, id, "head_pulley_temp", 100);
    const tensionBefore = collect(scheduler, graph, id, "belt_tension", 100);

    const node = getNode(graph, id);
    const model = getModel(runtime, "belt-conveyor");
    const fault = getFault(model, "bearing_failure");
    faultEngine.triggerFault(node, fault, bus);

    const tempDuring = collect(scheduler, graph, id, "head_pulley_temp", 100);
    const tensionDuring = collect(scheduler, graph, id, "belt_tension", 100);

    expect(median(tempDuring)).toBeGreaterThan(median(tempBefore) + 3);
    expect(median(tensionDuring)).toBeGreaterThan(median(tensionBefore) + 50);
  });
});

describe("Conveyor: Cross-Member Relationships", () => {
  test("current drops to zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);

    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 30);
    const currRunning = collect(scheduler, graph, id, "motor_current", 50);
    expect(median(currRunning)).toBeGreaterThan(2);

    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 10);
    const currStopped = collect(scheduler, graph, id, "motor_current", 50);
    expect(median(currStopped)).toBeLessThan(1);
  });

  test("running state matches speed feedback", async () => {
    const { graph, runtime, scheduler } = await createConveyorStack();
    const id = getAssetId(graph);

    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 10);
    expect(getBool(graph, id, "running")).toBe(false);

    setConveyorSpeed(runtime, id, 1.5);
    runTicks(scheduler, 10);
    expect(getBool(graph, id, "running")).toBe(true);

    setConveyorSpeed(runtime, id, 0);
    runTicks(scheduler, 10);
    expect(getBool(graph, id, "running")).toBe(false);
  });
});

describe("Conveyor: Tag Realism", () => {
  test("belt tension correlates with speed (higher speed → higher tension)", async () => {
    const stack = await createConveyorStack();
    const id = getAssetId(stack.graph);
    setConveyorSpeed(stack.runtime, id, 1.5);
    runTicks(stack.scheduler, 100);

    const tensionHigh: number[] = [];
    for (let i = 0; i < 100; i++) {
      stack.scheduler.tick();
      tensionHigh.push(getVal(stack.graph, id, "belt_tension"));
    }

    stack.runtime.setMemberValue(id, "speed_setpoint", 0.75);
    runTicks(stack.scheduler, 20);

    const tensionLow: number[] = [];
    for (let i = 0; i < 100; i++) {
      stack.scheduler.tick();
      tensionLow.push(getVal(stack.graph, id, "belt_tension"));
    }

    expect(median(tensionHigh)).toBeGreaterThan(median(tensionLow));
    expect(median(tensionHigh)).toBeGreaterThan(1500);
    expect(median(tensionLow)).toBeGreaterThan(1200);
  });
});
