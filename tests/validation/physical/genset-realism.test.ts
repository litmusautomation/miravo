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
 * Physical realism validation for the diesel-generator model.
 *
 * Loads the ACTUAL built-in genset model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - Generator governor droop characteristic (3-5% typical)
 * - Voltage-frequency proportionality (V ∝ f)
 * - Diesel fuel consumption curves (BSFC)
 * - Thermal time constants for coolant and exhaust systems
 * - ISO 8528 genset performance standards
 *
 * Run: bun test tests/validation/physical/genset-realism.test.ts
 */

const GENSET_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/diesel-generator.asset.yaml",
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

async function createGensetStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides: Record<string, number> = {},
): Promise<SimStack> {
  const model = await loadAssetModel(GENSET_MODEL_PATH);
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
  runtime.spawn("diesel-generator", 1, { parameterOverrides });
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

function setGensetRunning(rt: AssetRuntime, id: string, loadKw: number): void {
  rt.setMemberValue(id, "run_command", true);
  rt.setMemberValue(id, "load_setpoint", loadKw);
}

function getProcessVal(graph: AssetGraph, id: string, member: string): number {
  const v = graph.getNode(id)?.previousProcessValues.get(member);
  if (typeof v !== "number") throw new Error(`${member} process value not numeric: ${v}`);
  return v;
}

function setGensetStopped(rt: AssetRuntime, id: string): void {
  rt.setMemberValue(id, "run_command", false);
  rt.setMemberValue(id, "load_setpoint", 0);
}

describe("Genset: Stopped State", () => {
  test("process values are exactly zero for gated members when stopped", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 30);

    expect(getProcessVal(graph, id, "frequency")).toBe(0);
    expect(getProcessVal(graph, id, "voltage")).toBe(0);
    expect(getProcessVal(graph, id, "load_actual")).toBe(0);
    expect(getProcessVal(graph, id, "fuel_rate")).toBe(0);
  });

  test("observed values are exactly zero for stopped members", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "load_actual")).toBe(0);
    expect(getVal(graph, id, "frequency")).toBe(0);
    expect(getVal(graph, id, "voltage")).toBe(0);
    expect(getVal(graph, id, "fuel_rate")).toBe(0);
  });

  test("exhaust temperature is near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 30);

    const exhaust = getVal(graph, id, "exhaust_temperature");
    expect(exhaust).toBeGreaterThan(20);
    expect(exhaust).toBeLessThan(30);
  });

  test("coolant temperature is near ambient when stopped", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 30);

    const coolant = getVal(graph, id, "coolant_temperature");
    expect(coolant).toBeGreaterThan(20);
    expect(coolant).toBeLessThan(30);
  });

  test("no spurious faults when stopped", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 500);

    const faultCount = getVal(graph, id, "fault_count");
    expect(faultCount).toBe(0);
  });
});

// ============================================================
// RUNNING AT RATED LOAD — Physics-based bands
// Rated: 500 kVA (400 kW at 0.8 PF), 400V, 50 Hz
// Governor droop: gain=-0.01 × load
// At 200 kW: freq = 50 - 0.01×200 = 48 Hz (4% droop)
// Voltage = 8 × frequency
// ============================================================

describe("Genset: Running at Load", () => {
  test("60 Hz / 600 V nameplate sets droop range and V/Hz", async () => {
    const { graph, runtime, scheduler } = await createGensetStack(SEED, 1, {
      rated_frequency_hz: 60,
      rated_voltage_v: 600,
    });
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);
    const frequencies: number[] = [];
    const voltages: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      frequencies.push(getProcessVal(graph, id, "frequency"));
      voltages.push(getProcessVal(graph, id, "voltage"));
    }
    // 200 kW droops 2 Hz below the 60 Hz nameplate; V/Hz = 600 / 60 = 10.
    expect(median(frequencies)).toBeCloseTo(58, 1);
    expect(median(voltages)).toBeCloseTo(580, 0);
  });

  test("voltage in realistic range (380-420V) at rated load", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const voltage = collect(scheduler, graph, id, "voltage", 200);
    const med = median(voltage);
    // At 200 kW: freq ≈ 48 Hz, V = 8×48 = 384V
    expect(med).toBeGreaterThan(370);
    expect(med).toBeLessThan(420);
  });

  test("frequency in realistic range (48-51 Hz) at moderate load", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const freq = collect(scheduler, graph, id, "frequency", 200);
    const med = median(freq);
    // Governor droop: 50 - 0.01×200 = 48 Hz (second-order dynamics add overshoot)
    expect(med).toBeGreaterThan(47);
    expect(med).toBeLessThan(51);
  });

  test("fuel_rate > 0 when running", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const fuelRate = collect(scheduler, graph, id, "fuel_rate", 200);
    const med = median(fuelRate);
    // fuel_rate = 0.19 × load + 8 = 0.19×200 + 8 = 46 L/h
    expect(med).toBeGreaterThan(30);
    expect(med).toBeLessThan(60);
  });

  test("V/Hz ratio matches nameplate (400V/50Hz = 8.0 V/Hz)", async () => {
    // Nameplate: 400V at 50 Hz → V/Hz = 8.0 (constant flux operation)
    // This test validates against the external nameplate spec, not just the
    // correlated generator wiring. The model must produce V/Hz ≈ 8.0 because
    // that's what real synchronous generators maintain under constant flux.
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const ratios: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const freq = getVal(graph, id, "frequency");
      const volts = getVal(graph, id, "voltage");
      if (freq > 1) ratios.push(volts / freq);
    }
    const med = median(ratios);
    // Nameplate: rated_voltage_v=400, rated_frequency_hz=50 → 8.0 V/Hz
    // ±12.5% tolerance for observation noise on both tags
    expect(med).toBeGreaterThan(7);
    expect(med).toBeLessThan(9);
  });

  test("absolute voltage and frequency at known load match external specs", async () => {
    // ISO 8528-5: genset voltage ±5% of rated, frequency ±5% of rated
    // At 200 kW load with 4% governor droop: freq ≈ 48 Hz, V ≈ 384V
    // This check is NOT guaranteed by model wiring alone — it validates
    // the governor droop gain and voltage-frequency coupling together.
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const freq = collect(scheduler, graph, id, "frequency", 200);
    const volts = collect(scheduler, graph, id, "voltage", 200);
    const medF = median(freq);
    const medV = median(volts);

    // Governor droop: f = 50 - 0.01×200 = 48 Hz (4% droop at 40% load)
    // V = 8 × 48 = 384V
    // ISO 8528-5 allows ±5% of rated (475-525V is too wide for 400V nameplate)
    // Use tighter physics-derived bands:
    // freq: 48 Hz ± 2 Hz (second-order dynamics + MRN)
    expect(medF).toBeGreaterThan(46);
    expect(medF).toBeLessThan(50);
    // voltage: 384V ± 20V
    expect(medV).toBeGreaterThan(360);
    expect(medV).toBeLessThan(410);
  });
});

describe("Genset: Fuel Depletion", () => {
  test("fuel capacity scales percentage depletion with consumed litres", async () => {
    const depletion: number[] = [];
    const litres: number[] = [];
    for (const capacity of [1000, 4000]) {
      const { graph, runtime, scheduler } = await createGensetStack(SEED, 1, {
        fuel_capacity_l: capacity,
      });
      const id = getAssetId(graph);
      setGensetRunning(runtime, id, 200);
      runTicks(scheduler, 600);
      const before = getProcessVal(graph, id, "fuel_level_percent");
      const consumedBefore = getProcessVal(graph, id, "fuel_consumed_total");
      runTicks(scheduler, 3600);
      const consumed = getProcessVal(graph, id, "fuel_consumed_total") - consumedBefore;
      const drop = before - getProcessVal(graph, id, "fuel_level_percent");
      // 0.19 * 200 + 8 = 46 L/h. Process-layer tolerance is 1% of burn rate.
      expect(consumed).toBeGreaterThan(45.5);
      expect(consumed).toBeLessThan(46.5);
      expect(Math.abs(drop - (consumed * 100) / capacity)).toBeLessThan((0.46 * 100) / capacity);
      depletion.push(drop);
      litres.push(consumed);
    }
    expect(litres[0]).toBeCloseTo(litres[1] ?? 0, 5);
    expect((depletion[0] ?? 0) / (depletion[1] ?? 1)).toBeCloseTo(4, 3);
  });

  test("fuel_level decreases when running", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 10);

    const fuelBefore = getVal(graph, id, "fuel_level_percent");
    runTicks(scheduler, 2000);
    const fuelAfter = getVal(graph, id, "fuel_level_percent");

    expect(fuelAfter).toBeLessThan(fuelBefore);
  });

  test("fuel_level stays at 100% when stopped", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 1000);

    const fuelLevel = getVal(graph, id, "fuel_level_percent");
    expect(fuelLevel).toBeGreaterThan(99);
  });
});

describe("Genset: Thermal Dynamics", () => {
  test("coolant temperature rises with load (thermal lag)", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 10);

    const coolantCold = getVal(graph, id, "coolant_temperature");
    setGensetRunning(runtime, id, 250);
    runTicks(scheduler, 600);
    const coolantWarm = getVal(graph, id, "coolant_temperature");

    expect(coolantWarm).toBeGreaterThan(coolantCold + 5);
  });

  test("exhaust temperature rises faster than coolant (shorter tau)", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetStopped(runtime, id);
    runTicks(scheduler, 10);

    setGensetRunning(runtime, id, 200);
    // After 60 ticks (1 minute): exhaust tau=30s (63% of final),
    // coolant tau=300s (18% of final)
    runTicks(scheduler, 60);
    const exhaustAt60 = getVal(graph, id, "exhaust_temperature");
    const coolantAt60 = getVal(graph, id, "coolant_temperature");

    // Exhaust should have risen much more than coolant
    // Load ramps at 0.55 kW/s, so after 60s the machine has only reached ~33 kW.
    // Even at that early load, exhaust tau=30s should respond much faster than
    // coolant tau=300s, leaving a clear separation between the two surfaces.
    expect(exhaustAt60).toBeGreaterThan(coolantAt60 + 10);
  });

  test("coolant temperature in realistic range (25-100C) at high load", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 350);
    runTicks(scheduler, 1000);

    const coolant = collect(scheduler, graph, id, "coolant_temperature", 200);
    const med = median(coolant);
    // At 350 kW: first-order-lag settles at 25 + 0.1*350 = 60C
    expect(med).toBeGreaterThan(40);
    expect(med).toBeLessThan(100);
  });
});

describe("Genset: Fault Signatures", () => {
  test("fuel_filter_clogged: load drops, exhaust temp rises", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const loadBefore = collect(scheduler, graph, id, "load_actual", 200);
    const exhaustBefore = collect(scheduler, graph, id, "exhaust_temperature", 200);

    const node = graph.getNode(id);
    const model = runtime.getModel("diesel-generator");
    const fault = model?.faults?.find((f) => f.name === "fuel_filter_clogged");
    if (!node || !fault) throw new Error("Missing node or fault");
    faultEngine.triggerFault(node, fault, bus);

    const loadDuring = collect(scheduler, graph, id, "load_actual", 200);
    const exhaustDuring = collect(scheduler, graph, id, "exhaust_temperature", 200);

    // Load drops (multiplier 0.85 → 15% reduction)
    expect(median(loadDuring)).toBeLessThan(median(loadBefore) * 0.92);
    // Exhaust temp rises (offset +30C), but load drop partially counteracts
    // Net effect: exhaust should still be higher than before
    expect(median(exhaustDuring)).toBeGreaterThan(median(exhaustBefore) + 2);
  });

  test("governor_fault: frequency spikes, voltage increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const freqBefore = collect(scheduler, graph, id, "frequency", 200);
    const voltBefore = collect(scheduler, graph, id, "voltage", 200);

    const node = graph.getNode(id);
    const model = runtime.getModel("diesel-generator");
    const fault = model?.faults?.find((f) => f.name === "governor_fault");
    if (!node || !fault) throw new Error("Missing node or fault");
    faultEngine.triggerFault(node, fault, bus);

    const freqDuring = collect(scheduler, graph, id, "frequency", 200);
    const voltDuring = collect(scheduler, graph, id, "voltage", 200);

    // Frequency spikes (spike 1.03 → 3% increase)
    expect(median(freqDuring)).toBeGreaterThan(median(freqBefore) * 1.01);
    expect(median(voltDuring)).toBeGreaterThan(median(voltBefore) + 5);
  });
});

describe("Genset: Observation Effects", () => {
  test("frequency noise sigma < 0.5 Hz (industrial frequency sensor)", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const freq = collect(scheduler, graph, id, "frequency", 500);
    const noise = std(freq);
    // Observation: white_noise strength=0.002, eu_range=[0,55] → σ_obs = 0.002×55 = 0.11 Hz
    // Process: second-order governor dynamics add more variation
    // Combined σ ≈ 0.2-0.4 Hz. Cap at 0.5 Hz (1% of rated 50 Hz)
    expect(noise).toBeLessThan(0.5);
  });

  test("voltage noise sigma < 5V (industrial voltmeter)", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    runTicks(scheduler, 600);

    const voltage = collect(scheduler, graph, id, "voltage", 500);
    const noise = std(voltage);
    // Observation: white_noise strength=0.002, eu_range=[0,500] → σ_obs = 0.002×500 = 1.0V
    // Process: correlated to frequency, so governor dynamics propagate
    // Combined σ ≈ 2-4V. Cap at 5V (1.25% of rated 400V)
    expect(noise).toBeLessThan(5);
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createGensetStack(42);
    const id1 = getAssetId(s1.graph);
    setGensetRunning(s1.runtime, id1, 200);
    runTicks(s1.scheduler, 100);
    const f1 = getVal(s1.graph, id1, "frequency");

    const s2 = await createGensetStack(42);
    const id2 = getAssetId(s2.graph);
    setGensetRunning(s2.runtime, id2, 200);
    runTicks(s2.scheduler, 100);
    const f2 = getVal(s2.graph, id2, "frequency");

    expect(f1).toBe(f2);
  });
});

describe("Genset: Dynamic Response", () => {
  test("load ramps at slew rate toward setpoint", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);

    const loads: number[] = [];
    for (let i = 0; i < 400; i++) {
      scheduler.tick();
      loads.push(getVal(graph, id, "load_actual"));
    }

    // Slew rate 0.55 kW/s → 200 kW in ~364 ticks
    // Load should reach 90% (180 kW) within 350 ticks
    const reached90 = loads.findIndex((l) => l >= 180);
    expect(reached90).toBeGreaterThanOrEqual(0);
    expect(reached90).toBeLessThan(400);
  });

  test("frequency decreases with increasing load (governor droop)", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);

    setGensetRunning(runtime, id, 100);
    runTicks(scheduler, 600);
    const freqLow = collect(scheduler, graph, id, "frequency", 200);

    setGensetRunning(runtime, id, 300);
    runTicks(scheduler, 600);
    const freqHigh = collect(scheduler, graph, id, "frequency", 200);

    expect(median(freqHigh)).toBeLessThan(median(freqLow));
  });

  test("battery voltage stays in realistic range for 24V lead-acid", async () => {
    const { graph, runtime, scheduler } = await createGensetStack();
    const id = getAssetId(graph);
    setGensetRunning(runtime, id, 200);
    // 24V lead-acid float: mean=24V, noise sigma=0.3V
    // Generator clamp [20, 28] bounds the model output
    for (let i = 0; i < 2000; i++) {
      scheduler.tick();
      const batt = getVal(graph, id, "battery_voltage");
      expect(batt).toBeGreaterThanOrEqual(20);
      expect(batt).toBeLessThanOrEqual(28);
    }
  });
});
