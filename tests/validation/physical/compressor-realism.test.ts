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
 * Physical realism validation for the air-compressor model.
 *
 * Loads the ACTUAL built-in compressor model through the full engine pipeline
 * and asserts output against physics-derived bands:
 * - Reciprocating compressor thermodynamics (discharge temp, oil temp)
 * - Load/unload pressure cycling with hysteresis (7.5-8.5 bar band)
 * - ISO 10816-3 vibration severity zones
 * - Realistic sensor accuracy specs
 *
 * Run: bun test tests/validation/physical/compressor-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/air-compressor.asset.yaml",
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

async function createCompressorStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides: Readonly<Record<string, number>> = {},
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
  runtime.spawn("air-compressor", 1, { parameterOverrides });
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

function collectWhen(
  s: Scheduler,
  g: AssetGraph,
  id: string,
  member: string,
  conditionMember: string,
  threshold: number,
  maxTicks: number,
  minSamples: number,
): number[] {
  const vals: number[] = [];
  for (let i = 0; i < maxTicks && vals.length < minSamples; i++) {
    s.tick();
    if (getVal(g, id, conditionMember) > threshold) {
      vals.push(getVal(g, id, member));
    }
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

function setCompressorRun(rt: AssetRuntime, id: string, run: boolean): void {
  rt.setMemberValue(id, "run_command", run);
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

function safeIndex(arr: number[], i: number): number {
  const v = arr[i];
  if (v === undefined) throw new Error(`Index ${i} out of bounds`);
  return v;
}

describe("Compressor: Stopped State", () => {
  test("flow, current, vibration are zero when compressor is stopped", async () => {
    const { graph, runtime, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    setCompressorRun(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "discharge_flow")).toBe(0);
    expect(getVal(graph, id, "motor_current")).toBe(0);
    expect(getVal(graph, id, "vibration")).toBe(0);
  });

  test("oil pressure is near idle level when stopped", async () => {
    const { graph, runtime, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    setCompressorRun(runtime, id, false);
    runTicks(scheduler, 30);

    // correlated: factor=2.6, offset=0.7, source=load_tag=0 -> 0.7 bar
    const oilP = getVal(graph, id, "oil_pressure");
    expect(oilP).toBeGreaterThan(0.4);
    expect(oilP).toBeLessThan(1.2);
  });

  test("discharge temperature near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    setCompressorRun(runtime, id, false);
    runTicks(scheduler, 120);

    // first-order-lag: gain=38, bias=25, input=0 -> target=25 degC
    const temp = getVal(graph, id, "discharge_temperature");
    expect(temp).toBeGreaterThan(20);
    expect(temp).toBeLessThan(35);
  });
});

describe("Compressor: Loaded State", () => {
  test("discharge flow reaches rated cfm when loaded", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const flow = collectWhen(
      scheduler,
      graph,
      id,
      "discharge_flow",
      "compressor_load_tag",
      0.5,
      500,
      100,
    );
    expect(flow.length).toBeGreaterThan(50);
    const med = median(flow);
    // correlated: factor=100, offset=0, source=1 -> 100 cfm
    expect(med).toBeGreaterThan(80);
    expect(med).toBeLessThan(120);
  });

  test("a 45 kW compressor draws about 81 A at full load on 400 V", async () => {
    const { graph, scheduler } = await createCompressorStack(SEED, 1, { motor_power_kw: 45 });
    runTicks(scheduler, 50);
    const samples = collectWhen(
      scheduler,
      graph,
      getAssetId(graph),
      "motor_current",
      "compressor_load_tag",
      0.5,
      500,
      100,
    );
    expect(samples.length).toBeGreaterThan(50);
    expect(median(samples)).toBeGreaterThan(79);
    expect(median(samples)).toBeLessThan(84);
  });

  test("loaded, the motor draws its nameplate full-load current", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const curr = collectWhen(
      scheduler,
      graph,
      id,
      "motor_current",
      "compressor_load_tag",
      0.5,
      500,
      100,
    );
    expect(curr.length).toBeGreaterThan(50);
    const med = median(curr);
    // 22 kW, 400 V, pf 0.86, 93 % efficiency: I = 22,000 / (sqrt(3) x 400 x 0.86 x 0.93) = 39.7 A,
    // in line with IE3 four-pole 22 kW nameplates (39 to 41 A at 400 V)
    expect(med).toBeGreaterThan(38.5);
    expect(med).toBeLessThan(41);
    // at that power factor the current carries the shaft rating over the efficiency: 22 / 0.93 = 23.7 kW
    const inputKw = (Math.sqrt(3) * 400 * 0.86 * med) / 1000;
    expect(inputKw).toBeGreaterThan(23.0);
    expect(inputKw).toBeLessThan(24.3);
  });

  test("vibration in ISO 10816 Zone A range when healthy and loaded", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const vib = collectWhen(
      scheduler,
      graph,
      id,
      "vibration",
      "compressor_load_tag",
      0.5,
      500,
      100,
    );
    expect(vib.length).toBeGreaterThan(50);
    const med = median(vib);
    // healthy noise center=1.1, stddev=0.2
    expect(med).toBeGreaterThan(0.5);
    expect(med).toBeLessThan(2.5);
  });

  test("discharge temperature rises when loaded", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const temp = collectWhen(
      scheduler,
      graph,
      id,
      "discharge_temperature",
      "compressor_load_tag",
      0.5,
      500,
      100,
    );
    expect(temp.length).toBeGreaterThan(50);
    const med = median(temp);
    // first-order-lag: gain=38, bias=25, input=1 -> target=63 degC
    expect(med).toBeGreaterThan(35);
    expect(med).toBeLessThan(80);
  });

  test("oil temperature rises when loaded (slower tau=300s)", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    const temp = collectWhen(
      scheduler,
      graph,
      id,
      "oil_temperature",
      "compressor_load_tag",
      0.5,
      600,
      100,
    );
    expect(temp.length).toBeGreaterThan(50);
    const med = median(temp);
    // first-order-lag: gain=24, bias=30, input=1 -> target=54 degC
    expect(med).toBeGreaterThan(35);
    expect(med).toBeLessThan(65);
  });
});

describe("Compressor: Pressure Cycling", () => {
  test("a low-pressure setpoint band cycles the header between its own setpoints", async () => {
    const { graph, scheduler } = await createCompressorStack(SEED, 1, {
      load_pressure: 1.6,
      unload_pressure: 2.0,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 300);

    const pressure = collect(scheduler, graph, id, "header_pressure", 7200);
    const loadStates = new Set(collect(scheduler, graph, id, "compressor_load_tag", 3600));
    // settles around the 1.6 / 2.0 bar band (about 1.4 to 2.2 bar), never at shop-air pressure
    expect(Math.min(...pressure)).toBeGreaterThan(1.0);
    expect(Math.max(...pressure)).toBeLessThan(2.6);
    expect(loadStates).toEqual(new Set([0, 1]));
  });

  test("running compressor sustains a higher header pressure than a stopped compressor", async () => {
    const running = await createCompressorStack();
    const runningId = getAssetId(running.graph);
    runTicks(running.scheduler, 120);
    const runningPressure = collect(
      running.scheduler,
      running.graph,
      runningId,
      "header_pressure",
      240,
    );

    const stopped = await createCompressorStack();
    const stoppedId = getAssetId(stopped.graph);
    setCompressorRun(stopped.runtime, stoppedId, false);
    runTicks(stopped.scheduler, 120);
    const stoppedPressure = collect(
      stopped.scheduler,
      stopped.graph,
      stoppedId,
      "header_pressure",
      240,
    );

    expect(median(runningPressure)).toBeGreaterThan(median(stoppedPressure) + 1.0);
  });

  test("header pressure stays within physical bounds and has a 7–9 bar median", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const pressure = collect(scheduler, graph, id, "header_pressure", 500);
    for (const p of pressure) {
      expect(p).toBeGreaterThanOrEqual(5.0);
      expect(p).toBeLessThanOrEqual(9.5);
    }
    const med = median(pressure);
    expect(med).toBeGreaterThan(7.0);
    expect(med).toBeLessThan(9.0);
  });

  test("load/unload cycling occurs (demand tag toggles)", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);

    let loadCount = 0;
    let prevLoad = 0;
    for (let i = 0; i < 1000; i++) {
      scheduler.tick();
      const load = getVal(graph, id, "compressor_demand_tag");
      if (load > 0.5 && prevLoad <= 0.5) loadCount++;
      prevLoad = load;
    }
    expect(loadCount).toBeGreaterThanOrEqual(1);
  });

  test("load_cycles counts exactly one per load transition", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);

    let prevLoad = 0;
    let transitions = 0;
    for (let i = 0; i < 3000; i++) {
      scheduler.tick();
      const load = getVal(graph, id, "compressor_load_tag");
      if (load > 0.5 && prevLoad <= 0.5) transitions++;
      prevLoad = load;
      expect(getVal(graph, id, "load_cycles")).toBe(transitions);
    }
    expect(transitions).toBeGreaterThanOrEqual(2);
  });

  test("loaded intervals build header pressure above unloaded intervals", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 120);

    const loadedPressure: number[] = [];
    const unloadedPressure: number[] = [];
    for (let i = 0; i < 600; i++) {
      scheduler.tick();
      const pressure = getVal(graph, id, "header_pressure");
      const load = getVal(graph, id, "compressor_load_tag");
      if (load > 0.5) {
        loadedPressure.push(pressure);
      } else {
        unloadedPressure.push(pressure);
      }
    }

    expect(loadedPressure.length).toBeGreaterThan(50);
    expect(unloadedPressure.length).toBeGreaterThan(50);
    expect(median(loadedPressure)).toBeGreaterThan(median(unloadedPressure) + 0.1);
  });
});

describe("Compressor: Observation Effects", () => {
  test("all values stay within eu_range (clamping works)", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    for (let i = 0; i < 3000; i++) {
      scheduler.tick();
      const flow = getVal(graph, id, "discharge_flow");
      const vib = getVal(graph, id, "vibration");
      const pressure = getVal(graph, id, "header_pressure");
      expect(flow).toBeGreaterThanOrEqual(0);
      expect(flow).toBeLessThanOrEqual(1200);
      expect(vib).toBeGreaterThanOrEqual(0);
      expect(vib).toBeLessThanOrEqual(15);
      expect(pressure).toBeGreaterThanOrEqual(0);
      expect(pressure).toBeLessThanOrEqual(20);
    }
  });

  test("header pressure noise bounded (sigma < 0.5 bar)", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const pressure = collect(scheduler, graph, id, "header_pressure", 300);
    const noise = std(pressure);
    // white_noise: 0.002 * 20 = 0.04 bar stddev + mean-reverting process noise
    expect(noise).toBeLessThan(0.5);
  });

  test("discharge flow noise bounded when loaded (sigma < 5 cfm)", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const flow = collectWhen(
      scheduler,
      graph,
      id,
      "discharge_flow",
      "compressor_load_tag",
      0.5,
      500,
      200,
    );
    if (flow.length > 50) {
      const noise = std(flow);
      // white_noise: 0.002 * 1200 = 2.4 cfm stddev
      expect(noise).toBeLessThan(5);
    }
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createCompressorStack(42);
    const id1 = getAssetId(s1.graph);
    runTicks(s1.scheduler, 100);
    const f1 = getVal(s1.graph, id1, "header_pressure");

    const s2 = await createCompressorStack(42);
    const id2 = getAssetId(s2.graph);
    runTicks(s2.scheduler, 100);
    const f2 = getVal(s2.graph, id2, "header_pressure");

    expect(f1).toBe(f2);
  });
});

describe("Compressor: Fault Signatures", () => {
  test("bearing_wear: vibration spikes, oil temp increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 100);

    const vibBefore = collectWhen(
      scheduler,
      graph,
      id,
      "vibration",
      "compressor_load_tag",
      0.5,
      400,
      100,
    );

    const node = getNode(graph, id);
    const model = getModel(runtime, "air-compressor");
    const fault = getFault(model, "bearing_wear");
    faultEngine.triggerFault(node, fault, bus);

    const vibDuring = collectWhen(
      scheduler,
      graph,
      id,
      "vibration",
      "compressor_load_tag",
      0.5,
      400,
      100,
    );

    if (vibBefore.length > 20 && vibDuring.length > 20) {
      expect(median(vibDuring)).toBeGreaterThan(median(vibBefore) * 1.1);
    }
  });

  test("valve_leak: the header collapses to ~40 % over the 30 s onset, so downstream users (press clamp) lose air", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 200);
    const before = collect(scheduler, graph, id, "header_pressure", 40);

    faultEngine.triggerFault(
      getNode(graph, id),
      getFault(getModel(runtime, "air-compressor"), "valve_leak"),
      bus,
    );
    runTicks(scheduler, 40);
    const during = collect(scheduler, graph, id, "header_pressure", 40);
    runTicks(scheduler, 300);
    const after = collect(scheduler, graph, id, "header_pressure", 40);

    expect(median(before)).toBeGreaterThan(7.4);
    expect(median(during)).toBeLessThan(median(before) * 0.5);
    expect(median(during)).toBeGreaterThan(median(before) * 0.3);
    expect(median(after)).toBeGreaterThan(7.4);
  });

  test("oil_degradation: oil pressure drops", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const oilPBefore = collectWhen(
      scheduler,
      graph,
      id,
      "oil_pressure",
      "compressor_load_tag",
      0.5,
      200,
      80,
    );

    const node = getNode(graph, id);
    const model = getModel(runtime, "air-compressor");
    const fault = getFault(model, "oil_degradation");
    faultEngine.triggerFault(node, fault, bus);

    const oilPDuring = collectWhen(
      scheduler,
      graph,
      id,
      "oil_pressure",
      "compressor_load_tag",
      0.5,
      500,
      80,
    );

    // Oil pressure drops (multiplier 0.85): 3.3 * 0.85 = 2.805 vs ~3.3
    if (oilPBefore.length > 30 && oilPDuring.length > 30) {
      expect(median(oilPDuring)).toBeLessThan(median(oilPBefore) * 0.95);
    }
  });
});

describe("Compressor: Cross-Member Relationships", () => {
  test("flow and current correlate with load tag", async () => {
    const { graph, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 50);

    const loadVals: number[] = [];
    const flowVals: number[] = [];
    const currVals: number[] = [];
    for (let i = 0; i < 500; i++) {
      scheduler.tick();
      loadVals.push(getVal(graph, id, "compressor_load_tag"));
      flowVals.push(getVal(graph, id, "discharge_flow"));
      currVals.push(getVal(graph, id, "motor_current"));
    }

    const loadedIndices = loadVals.map((v, i) => (v > 0.5 ? i : -1)).filter((i) => i >= 0);
    const unloadedIndices = loadVals.map((v, i) => (v <= 0.5 ? i : -1)).filter((i) => i >= 0);

    if (loadedIndices.length > 10 && unloadedIndices.length > 10) {
      const loadedFlow = median(loadedIndices.map((i) => safeIndex(flowVals, i)));
      const unloadedFlow = median(unloadedIndices.map((i) => safeIndex(flowVals, i)));
      expect(loadedFlow).toBeGreaterThan(unloadedFlow + 30);

      const loadedCurr = median(loadedIndices.map((i) => safeIndex(currVals, i)));
      const unloadedCurr = median(unloadedIndices.map((i) => safeIndex(currVals, i)));
      expect(loadedCurr).toBeGreaterThan(unloadedCurr + 10);
    }
  });

  test("oil pressure higher when loaded than unloaded", async () => {
    const { graph, runtime, scheduler } = await createCompressorStack();
    const id = getAssetId(graph);

    setCompressorRun(runtime, id, false);
    runTicks(scheduler, 30);
    const oilPStopped = collect(scheduler, graph, id, "oil_pressure", 50);

    setCompressorRun(runtime, id, true);
    runTicks(scheduler, 100);
    const oilPLoaded = collectWhen(
      scheduler,
      graph,
      id,
      "oil_pressure",
      "compressor_load_tag",
      0.5,
      400,
      50,
    );

    if (oilPLoaded.length > 20) {
      // factor=2.6, offset=0.7: loaded=3.3 bar, unloaded=0.7 bar
      expect(median(oilPLoaded)).toBeGreaterThan(median(oilPStopped) + 1.0);
    }
  });
});

describe("Compressor: Tag Realism", () => {
  test("vibration is higher when loaded than when unloaded", async () => {
    const stack = await createCompressorStack();
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 200);

    const loadedVib: number[] = [];
    const unloadedVib: number[] = [];
    for (let i = 0; i < 800; i++) {
      stack.scheduler.tick();
      const load = getVal(stack.graph, id, "compressor_load_tag");
      const vib = getVal(stack.graph, id, "vibration");
      if (load > 0.5) loadedVib.push(vib);
      else unloadedVib.push(vib);
    }

    expect(loadedVib.length).toBeGreaterThan(50);
    expect(unloadedVib.length).toBeGreaterThan(50);
    expect(median(loadedVib)).toBeGreaterThan(median(unloadedVib) + 0.15);
  });

  test("pressure cycling has per-cycle timing variation", async () => {
    const stack = await createCompressorStack();
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 100);

    let prevLoad = getVal(stack.graph, id, "compressor_load_tag");
    let ticksSinceTransition = 0;
    const cycleDurations: number[] = [];

    for (let i = 0; i < 2000; i++) {
      stack.scheduler.tick();
      ticksSinceTransition++;
      const load = getVal(stack.graph, id, "compressor_load_tag");
      if (load !== prevLoad) {
        cycleDurations.push(ticksSinceTransition);
        ticksSinceTransition = 0;
      }
      prevLoad = load;
    }

    expect(cycleDurations.length).toBeGreaterThan(4);
    const durStd = std(cycleDurations);
    expect(durStd).toBeGreaterThan(0.5);
  });
});
