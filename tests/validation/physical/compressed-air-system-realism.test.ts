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
import { AssetModelSchema } from "../../../packages/shared/src/index.ts";

/**
 * Physical realism validation for the compressed-air-system model.
 *
 * Loads the built-in system through the engine pipeline with a stub compressor (supply) and a stub
 * machine (demand) bound to its ports. Asserts the receiver's pressure balance (pressure rises when
 * supply beats demand and falls when it does not, at the rate the receiver volume gives), the
 * leak's pressure dependence, the filter pressure drop, the dryer's dew point and the three faults.
 *
 * Run: bun test tests/validation/physical/compressed-air-system-realism.test.ts
 */

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");

const SEED = 42;
const TICK_MS = 1000;

const SOURCE = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "source" },
  members: {
    supply: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
    demand: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
  },
});

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly faultEngine: FaultEngine;
  readonly bus: ReturnType<typeof createEventBus>;
}

async function createStack(
  parameterOverrides: Readonly<Record<string, number>> = {},
  compressorCfm?: number,
  units = 1,
): Promise<Stack> {
  const model = await loadAssetModel(resolve(MODELS_DIR, "compressed-air-system.asset.yaml"));
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(SOURCE);
  runtime.spawn("source", 1, { assetName: "source-001" });
  if (compressorCfm) {
    runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, "air-compressor.asset.yaml")));
    for (let unit = 1; unit <= units; unit++)
      runtime.spawn("air-compressor", 1, {
        assetName: `compressor-00${unit}`,
        parameterOverrides: { rated_cfm: compressorCfm, unit_number: unit },
        inputBindings: {
          header_pressure_in: { asset: "air-001", member: "header_pressure" },
          ...(units > 1 ? { lead_unit: { asset: "air-001", member: "lead_unit" } } : {}),
        },
      });
  }
  const compressors = Array.from({ length: units }, (_, i) => ({
    asset: `compressor-00${i + 1}`,
    member: "discharge_flow",
  }));
  runtime.spawn("compressed-air-system", 1, {
    assetName: "air-001",
    parameterOverrides,
    inputBindings: {
      supply_flow_cfm: compressorCfm ? compressors : { asset: "source-001", member: "supply" },
      demand_cfm: { asset: "source-001", member: "demand" },
    },
  });
  return { graph, runtime, scheduler, faultEngine, bus };
}

const ID = "air-001";

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(ID)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function setFlows(s: Stack, supply: number, demand: number): void {
  s.runtime.setMemberValue("source-001", "supply", supply);
  s.runtime.setMemberValue("source-001", "demand", demand);
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function collect(s: Stack, member: string, ticks: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    out.push(val(s, member));
  }
  return out;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

function trigger(s: Stack, name: string): void {
  const node = s.graph.getNode(ID);
  const fault = s.runtime.getModel("compressed-air-system")?.faults?.find((f) => f.name === name);
  if (!node || !fault) throw new Error(`Fault ${name} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

describe("Compressed air system: lead rotation", () => {
  test("the sequencer hands the lead on every rotation; the lag unit stays unloaded and the header holds the band", async () => {
    const s = await createStack({ lead_units: 2, lead_rotation_h: 1 }, 50, 2);
    setFlows(s, 0, 20);
    const loaded = (id: string) => s.graph.getNode(id)?.members.get("running")?.value === true;
    run(s, 300);
    const hours: { lead: number; loaded: [number, number]; min: number; max: number }[] = [];
    for (let h = 0; h < 3; h++) {
      const hour = {
        lead: val(s, "lead_unit"),
        loaded: [0, 0] as [number, number],
        min: Number.POSITIVE_INFINITY,
        max: 0,
      };
      // from 5 min into the hour to its end: the old lead can still be loaded at the handover
      for (let t = 300; t < 3600; t++) {
        s.scheduler.tick();
        if (loaded("compressor-001")) hour.loaded[0]++;
        if (loaded("compressor-002")) hour.loaded[1]++;
        hour.min = Math.min(hour.min, val(s, "header_pressure"));
        hour.max = Math.max(hour.max, val(s, "header_pressure"));
      }
      hours.push(hour);
      for (let t = 0; t < 300; t++) {
        s.scheduler.tick();
        hour.min = Math.min(hour.min, val(s, "header_pressure"));
        hour.max = Math.max(hour.max, val(s, "header_pressure"));
      }
    }
    expect(hours.map((h) => h.lead)).toEqual([1, 2, 1]);
    for (const h of hours) {
      const [lead, lag] = h.lead === 1 ? h.loaded : [h.loaded[1], h.loaded[0]];
      // 20 cfm of machines plus about 6 cfm of leak from a 50 cfm unit: loaded about half the time
      expect(lead / 3300).toBeGreaterThan(0.3);
      expect(lead / 3300).toBeLessThan(0.8);
      expect(lag).toBe(0);
      expect(h.min).toBeGreaterThan(7.2);
      expect(h.max).toBeLessThan(8.7);
    }
  });
});

describe("Compressed air system: header pressure", () => {
  test("boots at 8.3 bar and, with no compressor, the machines and leak draw it down", async () => {
    const s = await createStack();
    setFlows(s, 0, 20);
    run(s, 5);
    expect(val(s, "header_pressure")).toBeGreaterThan(8.2);
    const early = val(s, "header_pressure");
    run(s, 120);
    expect(val(s, "header_pressure")).toBeLessThan(early);
  });

  test("net free air moves the header at the receiver's rate: 100 cfm into 3 m3 is 0.9 bar a minute", async () => {
    const s = await createStack();
    setFlows(s, 100, 0);
    run(s, 5);
    const start = val(s, "header_pressure");
    run(s, 60);
    const rise = val(s, "header_pressure") - start;
    // 100 cfm less the 6 cfm leak and 0.3 cfm drain: 93.7 cfm x 0.000478 bar/s per cfm / 3 m3 x 60 s
    expect(rise).toBeGreaterThan(0.8);
    expect(rise).toBeLessThan(1.0);
  });

  test("a bigger receiver moves the header more slowly in proportion", async () => {
    const small = await createStack({ receiver_volume_l: 1500 });
    const large = await createStack({ receiver_volume_l: 6000 });
    for (const s of [small, large]) {
      setFlows(s, 100, 0);
      run(s, 5);
    }
    const s0 = val(small, "header_pressure");
    const l0 = val(large, "header_pressure");
    run(small, 30);
    run(large, 30);
    const ratio = (val(small, "header_pressure") - s0) / (val(large, "header_pressure") - l0);
    expect(ratio).toBeGreaterThan(3.5);
    expect(ratio).toBeLessThan(4.5);
  });

  test("supply that matches demand holds the pressure", async () => {
    const s = await createStack();
    setFlows(s, 26.3, 20);
    run(s, 5);
    const start = val(s, "header_pressure");
    run(s, 300);
    expect(Math.abs(val(s, "header_pressure") - start)).toBeLessThan(0.15);
  });

  test("leakage grows with pressure and totals into the demand", async () => {
    const s = await createStack({ leak_cfm: 40 });
    setFlows(s, 0, 10);
    run(s, 5);
    expect(val(s, "leak_flow")).toBeGreaterThan(40 * (8.2 / 8));
    expect(val(s, "leak_flow")).toBeLessThan(40 * (8.4 / 8) + 1);
    expect(val(s, "total_demand_cfm")).toBeGreaterThan(50);
    expect(Math.abs(val(s, "total_demand_cfm") - 10 - val(s, "leak_flow") - 0.3)).toBeLessThan(1);
  });
});

describe("Compressed air system: receiver, filters and dryer", () => {
  test("the filter pressure drop grows with the square of the flow and the receiver reads the header plus it", async () => {
    const s = await createStack();
    setFlows(s, 0, 0);
    run(s, 5);
    const light = val(s, "filter_dp_bar");
    expect(light).toBeGreaterThan(0.11);
    expect(light).toBeLessThan(0.14);
    setFlows(s, 0, 250);
    run(s, 3);
    // 256 cfm total against the 250 cfm rating: 0.12 + 0.25 x 1.05
    expect(val(s, "filter_dp_bar")).toBeGreaterThan(0.36);
    expect(val(s, "filter_dp_bar")).toBeLessThan(0.41);
    expect(
      Math.abs(val(s, "receiver_pressure") - val(s, "header_pressure") - val(s, "filter_dp_bar")),
    ).toBeLessThan(0.1);
  });

  test("the dryer holds the pressure dew point at its setpoint", async () => {
    const s = await createStack();
    setFlows(s, 50, 40);
    run(s, 60);
    const dew = collect(s, "dew_point_degc", 3600);
    expect(Math.min(...dew)).toBeGreaterThan(1.5);
    expect(Math.max(...dew)).toBeLessThan(4.5);
    expect(mean(dew)).toBeGreaterThan(2.5);
    expect(mean(dew)).toBeLessThan(3.5);
  });
});

describe("Compressed air system: faults", () => {
  test("a leaking compressor loses real discharge, draining the receiver until the valve recovers", async () => {
    const s = await createStack({ receiver_volume_l: 300, leak_cfm: 2, rated_flow_cfm: 20 }, 20);
    s.runtime.setMemberValue("source-001", "demand", 10);
    const compressor = s.graph.getNode("compressor-001");
    if (!compressor) throw new Error("Missing compressor-001");
    const supply = collect(s, "supply_flow", 180);
    expect(Math.max(...supply)).toBeGreaterThan(19);
    expect(val(s, "header_pressure")).toBeGreaterThan(7.3);
    s.runtime.triggerFault("compressor-001", "valve_leak");
    run(s, 190);
    expect(compressor.members.get("compressor_load_tag")?.value).toBe(1);
    expect(val(s, "supply_flow")).toBeLessThan(2);
    expect(val(s, "header_pressure")).toBeLessThan(6);
    expect(
      Math.abs(
        Number(compressor.members.get("header_pressure")?.value) - val(s, "header_pressure"),
      ),
    ).toBeLessThan(0.2);
    run(s, 90);
    expect(val(s, "supply_flow")).toBeGreaterThan(19);
    run(s, 400);
    expect(val(s, "header_pressure")).toBeGreaterThan(7.3);
  });

  test("dryer failure lifts the dew point toward ambient over ten minutes", async () => {
    const s = await createStack();
    setFlows(s, 50, 40);
    run(s, 60);
    trigger(s, "dryer_failure");
    run(s, 1500);
    expect(val(s, "dew_point_degc")).toBeGreaterThan(15);
    expect(val(s, "dew_point_degc")).toBeLessThan(25);
  });

  test("a header leak adds 25 cfm of leak flow and the header sags against the same supply", async () => {
    const healthy = await createStack();
    const leaking = await createStack();
    for (const s of [healthy, leaking]) {
      setFlows(s, 26.3, 20);
      run(s, 60);
    }
    trigger(leaking, "header_leak");
    run(healthy, 300);
    run(leaking, 300);
    expect(val(leaking, "leak_flow") - val(healthy, "leak_flow")).toBeGreaterThan(20);
    expect(val(leaking, "leak_flow") - val(healthy, "leak_flow")).toBeLessThan(30);
    expect(val(healthy, "header_pressure") - val(leaking, "header_pressure")).toBeGreaterThan(1);
  });

  test("a drain stuck open bleeds 8 cfm", async () => {
    const s = await createStack();
    setFlows(s, 26.3, 20);
    run(s, 30);
    const before = val(s, "drain_flow");
    trigger(s, "receiver_drain_stuck");
    run(s, 120);
    expect(val(s, "drain_flow") - before).toBeGreaterThan(7);
    expect(val(s, "drain_flow") - before).toBeLessThan(9);
    expect(s.graph.getNode(ID)?.members.get("health_state")?.value).toBe("faulted");
  });
});
