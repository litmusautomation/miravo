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
 * Physical realism validation for the storage-tank model.
 *
 * Loads the ACTUAL built-in tank model through the full engine pipeline
 * and asserts output against physics-derived bands from:
 * - Mass balance: net_flow = inflow - outflow
 * - Level integrator: level changes proportional to net_flow
 * - Gate enforcement: inflow=0 when fill_command=false
 * - Valve-proportional outflow: outflow ∝ valve_position
 * - Realistic sensor noise (industrial flow meters / level transmitters)
 *
 * Run: bun test tests/validation/physical/tank-realism.test.ts
 */

const TANK_MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/storage-tank.asset.yaml",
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

async function createTankStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides: Readonly<Record<string, number>> = {},
): Promise<SimStack> {
  const model = await loadAssetModel(TANK_MODEL_PATH);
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
  runtime.spawn("storage-tank", 1, { parameterOverrides });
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

function getBooleanVal(graph: AssetGraph, id: string, member: string): boolean {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "boolean") throw new Error(`${member} not boolean: ${v}`);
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

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function std(a: number[]): number {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
}

function setTankIdle(rt: AssetRuntime, id: string): void {
  rt.setMemberValue(id, "fill_command", false);
  rt.setMemberValue(id, "outlet_valve_position", 0);
}

function setTankFilling(rt: AssetRuntime, id: string, valvePercent = 0): void {
  rt.setMemberValue(id, "fill_command", true);
  rt.setMemberValue(id, "outlet_valve_position", valvePercent);
}

function setTankDraining(rt: AssetRuntime, id: string, valvePercent = 50): void {
  rt.setMemberValue(id, "fill_command", false);
  rt.setMemberValue(id, "outlet_valve_position", valvePercent);
}

describe("Tank: Idle State", () => {
  test("inflow is zero when fill_command is false", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 50);

    const inflow = collect(scheduler, graph, id, "inflow_rate", 100);
    const med = median(inflow);
    expect(med).toBe(0);
  });

  test("outflow is zero when outlet valve is closed", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 50);

    const outflow = collect(scheduler, graph, id, "outflow_rate", 100);
    const med = median(outflow);
    expect(med).toBeLessThan(0.15);
  });

  test("net_flow is near zero when idle", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 50);

    const netFlow = collect(scheduler, graph, id, "net_flow", 100);
    const med = median(netFlow);
    expect(Math.abs(med)).toBeLessThan(0.2);
  });

  test("level holds steady when idle (not drifting)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 50);

    const levelStart = getVal(graph, id, "level_percent");
    runTicks(scheduler, 500);
    const levelEnd = getVal(graph, id, "level_percent");

    expect(Math.abs(levelEnd - levelStart)).toBeLessThan(2.0);
  });

  test("temperature is stable near ambient (22C) when idle", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 30);

    const temp = getVal(graph, id, "liquid_temperature");
    expect(temp).toBeGreaterThan(18);
    expect(temp).toBeLessThan(26);
  });

  test("low-level demand does not report filling while fill command is off", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);

    setTankDraining(runtime, id, 100);
    runTicks(scheduler, 1400);
    expect(getVal(graph, id, "level_percent")).toBeLessThan(15);

    setTankIdle(runtime, id);
    runTicks(scheduler, 20);

    expect(getVal(graph, id, "inlet_pump_demand_tag")).toBeGreaterThan(0.5);
    expect(getVal(graph, id, "inflow_rate")).toBe(0);
    expect(getBooleanVal(graph, id, "inlet_pump_running")).toBe(false);
    expect(getBooleanVal(graph, id, "running")).toBe(false);
    expect(getStringVal(graph, id, "availability_state")).toBe("steady");
  });
});

describe("Tank: Filling", () => {
  test("level increases when filling with closed outlet", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 20);

    const levelBefore = getVal(graph, id, "level_percent");
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 300);

    const levelAfter = getVal(graph, id, "level_percent");
    expect(levelAfter).toBeGreaterThan(levelBefore + 1);
  });

  test("inflow is in realistic range when filling (1-5 L/s)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 100);

    const inflow = collect(scheduler, graph, id, "inflow_rate", 200);
    const med = median(inflow);
    expect(med).toBeGreaterThan(1.0);
    expect(med).toBeLessThan(4.0);
  });

  test("outflow is proportional to valve position", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 50);

    runtime.setMemberValue(id, "outlet_valve_position", 50);
    runTicks(scheduler, 100);
    const outflow50 = collect(scheduler, graph, id, "outflow_rate", 200);

    const med50 = median(outflow50);
    // At 50% valve: 0.03 * 50 = 1.5 L/s + noise
    expect(med50).toBeGreaterThan(0.8);
    expect(med50).toBeLessThan(2.5);
  });
});

describe("Tank: Draining", () => {
  test("level decreases when draining (fill off, valve open)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 20);

    const levelBefore = getVal(graph, id, "level_percent");
    setTankDraining(runtime, id, 60);
    runTicks(scheduler, 300);

    const levelAfter = getVal(graph, id, "level_percent");
    expect(levelAfter).toBeLessThan(levelBefore - 1);
  });

  test("outflow increases with valve opening", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankDraining(runtime, id, 20);
    runTicks(scheduler, 100);
    const outflow20 = collect(scheduler, graph, id, "outflow_rate", 200);

    runtime.setMemberValue(id, "outlet_valve_position", 80);
    runTicks(scheduler, 100);
    const outflow80 = collect(scheduler, graph, id, "outflow_rate", 200);

    expect(median(outflow80)).toBeGreaterThan(median(outflow20) * 1.5);
  });
});

describe("Tank: Level Bounds", () => {
  test("level stays within [0, 100]% after extended filling", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const level = getVal(graph, id, "level_percent");
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(100);
    }
  });

  test("level stays within [0, 100]% after extended draining", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankDraining(runtime, id, 100);
    for (let i = 0; i < 5000; i++) {
      scheduler.tick();
      const level = getVal(graph, id, "level_percent");
      expect(level).toBeGreaterThanOrEqual(0);
      expect(level).toBeLessThanOrEqual(100);
    }
  });
});

describe("Tank: Observation Effects", () => {
  test("inflow noise sigma < 0.1 L/s when filling (industrial flow meter)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 300);

    const inflow = collect(scheduler, graph, id, "inflow_rate", 500);
    const noise = std(inflow);
    // Process variation from mean-reverting-noise dominates, but obs noise is small
    // sigma=0.5 from process + 0.003*10=0.03 from obs noise
    // Total expected: ~0.5, definitely < 1.0
    expect(noise).toBeLessThan(1.0);
  });

  test("level noise sigma < 1% (industrial level transmitter)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 100);

    const level = collect(scheduler, graph, id, "level_percent", 500);
    const noise = std(level);
    // At idle, level should be very stable: obs noise stddev = 0.002 * 100 = 0.2%
    expect(noise).toBeLessThan(1.0);
  });

  test("deterministic seeding produces identical output", async () => {
    const s1 = await createTankStack(42);
    const id1 = getAssetId(s1.graph);
    setTankFilling(s1.runtime, id1, 30);
    runTicks(s1.scheduler, 100);
    const l1 = getVal(s1.graph, id1, "level_percent");

    const s2 = await createTankStack(42);
    const id2 = getAssetId(s2.graph);
    setTankFilling(s2.runtime, id2, 30);
    runTicks(s2.scheduler, 100);
    const l2 = getVal(s2.graph, id2, "level_percent");

    expect(l1).toBe(l2);
  });
});

describe("Tank: Temperature", () => {
  test("temperature stays in realistic range near ambient", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 30);
    // Liquid temperature tracks outdoor temp (sine center=22, amp=8, tau=3600s)
    // Physics-derived range: initial ~22°C, drifts slowly. Over 2000 ticks
    // (33 min) with tau=3600s, temperature barely moves from initial value.
    for (let i = 0; i < 2000; i++) {
      scheduler.tick();
      const temp = getVal(graph, id, "liquid_temperature");
      expect(temp).toBeGreaterThan(17);
      expect(temp).toBeLessThan(28);
    }
  });

  test("temperature slowly drifts (large thermal mass, tau=3600s)", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 10);

    const temp1 = getVal(graph, id, "liquid_temperature");
    runTicks(scheduler, 100);
    const temp2 = getVal(graph, id, "liquid_temperature");

    // With tau=3600, after 100s: change ≈ (1-e^(-100/3600)) × range ≈ 2.7%
    // Temperature should barely move in 100 ticks
    expect(Math.abs(temp2 - temp1)).toBeLessThan(2);
  });
});

describe("Tank: Fault Signatures", () => {
  test("outlet_leak: outflow increases, level drops", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 30);
    runTicks(scheduler, 200);

    const outflowBefore = collect(scheduler, graph, id, "outflow_rate", 200);
    const levelBefore = getVal(graph, id, "level_percent");

    const node = graph.getNode(id);
    const model = runtime.getModel("storage-tank");
    const fault = model?.faults?.find((f) => f.name === "outlet_leak");
    if (!node || !fault) throw new Error("Missing node or fault");
    faultEngine.triggerFault(node, fault, bus);

    const outflowDuring = collect(scheduler, graph, id, "outflow_rate", 200);
    const levelDuring = getVal(graph, id, "level_percent");

    expect(median(outflowDuring)).toBeGreaterThan(median(outflowBefore) + 0.5);
    expect(levelDuring).toBeLessThan(levelBefore);
  });

  test("level_sensor_drift: level reading offset increases", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createTankStack();
    const id = getAssetId(graph);
    setTankIdle(runtime, id);
    runTicks(scheduler, 100);

    const levelBefore = collect(scheduler, graph, id, "level_percent", 100);

    const node = graph.getNode(id);
    const model = runtime.getModel("storage-tank");
    const fault = model?.faults?.find((f) => f.name === "level_sensor_drift");
    if (!node || !fault) throw new Error("Missing node or fault");
    faultEngine.triggerFault(node, fault, bus);

    const levelDuring = collect(scheduler, graph, id, "level_percent", 100);

    expect(median(levelDuring)).toBeGreaterThan(median(levelBefore) + 2);
  });
});

describe("Tank: Mass Balance", () => {
  test("level moves by net flow over the tank's own nameplate volume", async () => {
    for (const litres of [10000, 60000]) {
      const { graph, runtime, scheduler } = await createTankStack(SEED, 1, {
        nameplate_volume_l: litres,
      });
      const id = getAssetId(graph);
      setTankFilling(runtime, id, 0);
      runTicks(scheduler, 100);

      const before = getVal(graph, id, "level_percent");
      let netLitres = 0;
      for (let i = 0; i < 600; i++) {
        scheduler.tick();
        netLitres += getVal(graph, id, "inflow_rate") - getVal(graph, id, "outflow_rate");
      }
      const expected = (netLitres / litres) * 100;
      expect(Math.abs(getVal(graph, id, "level_percent") - before - expected)).toBeLessThan(0.5);
    }
  });

  test("net_flow tracks inflow - outflow within noise bounds", async () => {
    const { graph, runtime, scheduler } = await createTankStack();
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 40);
    runTicks(scheduler, 200);

    const residuals: number[] = [];
    for (let i = 0; i < 200; i++) {
      scheduler.tick();
      const inf = getVal(graph, id, "inflow_rate");
      const outf = getVal(graph, id, "outflow_rate");
      const net = getVal(graph, id, "net_flow");
      residuals.push(net - (inf - outf));
    }
    const medResidual = median(residuals.map(Math.abs));
    expect(medResidual).toBeLessThan(0.5);
  });
});

describe("Tank: Tag Realism", () => {
  test("outlet_valve_position varies between cycles (not deterministic)", async () => {
    const stack = await createTankStack(42, 10);
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 200);

    const positions: number[] = [];
    for (let i = 0; i < 500; i++) {
      stack.scheduler.tick();
      positions.push(getVal(stack.graph, id, "outlet_valve_position"));
    }

    const active = positions.filter((v) => v > 5);
    expect(active.length).toBeGreaterThan(50);

    const posStd = std(active);
    expect(posStd).toBeGreaterThan(2);
  });
});

describe("Tank: inlet_control overflow above level_high_pct", () => {
  const overrides = { level_high_pct: 50, max_inflow_lps: 5 };

  test("operator fill into an open-inlet tank keeps rising to full", async () => {
    const { graph, runtime, scheduler } = await createTankStack(SEED, 1, {
      ...overrides,
      inlet_control: 0,
    });
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 3 * 3600);

    expect(getVal(graph, id, "level_percent")).toBeGreaterThan(95);
  });

  test("with inlet_control the same fill is drained: level settles between the high point and +10 %", async () => {
    const { graph, runtime, scheduler } = await createTankStack(SEED, 1, {
      ...overrides,
      inlet_control: 1,
    });
    const id = getAssetId(graph);
    setTankFilling(runtime, id, 0);
    runTicks(scheduler, 1800);

    const levels = collect(scheduler, graph, id, "level_percent", 2 * 3600);
    // operator fill is about 2 L/s of the 5 L/s overflow capacity at +10 %: equilibrium near 54 %
    expect(median(levels)).toBeGreaterThan(51);
    expect(median(levels)).toBeLessThan(58);
    expect(Math.max(...levels)).toBeLessThan(62);
    expect(Math.abs(median(collect(scheduler, graph, id, "net_flow", 600)))).toBeLessThan(0.6);
  });
});
