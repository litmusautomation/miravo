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
 * Physical realism validation for the utility-meter model.
 *
 * Loads the built-in meter through the engine pipeline with a stub consumer bound to its load input.
 * Asserts the electric meter (active power as load plus residual, energy, 15-minute demand lag,
 * per-phase current from power, voltage, power factor, frequency) and the gas meter (flow,
 * totalized volume, pressure, temperature) against their physics.
 *
 * Run: bun test tests/validation/physical/utility-meter-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/utility-meter.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;
const HOUR = 3600;

const CONSUMER = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "consumer" },
  members: {
    load: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
  },
});

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly id: string;
}

async function createStack(
  medium: "electric" | "gas",
  parameterOverrides: Readonly<Record<string, number>> = {},
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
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
  runtime.registerModel(CONSUMER);
  runtime.spawn("consumer", 1, { assetName: "consumer-001" });
  const port = medium === "electric" ? "load_kw" : "load_m3h";
  runtime.spawn("utility-meter", 1, {
    assetName: "meter-001",
    parameterOverrides: { medium_gas: medium === "gas" ? 1 : 0, ...parameterOverrides },
    inputBindings: { [port]: { asset: "consumer-001", member: "load" } },
  });
  return { graph, runtime, scheduler, id: "meter-001" };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function setLoad(s: Stack, value: number): void {
  s.runtime.setMemberValue("consumer-001", "load", value);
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

describe("Utility meter: electric", () => {
  test("active power is the bound load plus the 15 kW residual with its noise", async () => {
    const s = await createStack("electric");
    setLoad(s, 100);
    run(s, 60);
    const power = collect(s, "power_kw", 1800);
    for (const p of power) {
      expect(p).toBeGreaterThan(112.9);
      expect(p).toBeLessThan(117.1);
    }
    expect(mean(power)).toBeGreaterThan(114);
    expect(mean(power)).toBeLessThan(116);
  });

  test("energy integrates power: one hour at about 115 kW reads about 115 kWh", async () => {
    const s = await createStack("electric");
    setLoad(s, 100);
    run(s, 60);
    const e0 = val(s, "energy_kwh");
    const power = mean(collect(s, "power_kw", HOUR));
    const e1 = val(s, "energy_kwh");
    expect(e1 - e0).toBeGreaterThan(power * 0.995);
    expect(e1 - e0).toBeLessThan(power * 1.005);
  });

  test("15-minute demand lags a load step: after one minute it has moved about a tenth of the step", async () => {
    const s = await createStack("electric");
    setLoad(s, 100);
    // Five time constants (75 min) settle the window at the steady 115 kW.
    run(s, 5 * 900);
    const before = val(s, "demand_kw");
    setLoad(s, 200);
    run(s, 60);
    const after = val(s, "demand_kw");
    // Power steps from about 115 to 215 kW; demand moves 100 x (1 - e^(-60/900)) = 6.5 kW in a minute.
    expect(after - before).toBeGreaterThan(5);
    expect(after - before).toBeLessThan(8);
    run(s, HOUR);
    expect(val(s, "demand_kw")).toBeGreaterThan(210);
  });

  test("phase currents follow P / (sqrt(3) V pf) with L1 about 2 % above L2", async () => {
    const s = await createStack("electric");
    setLoad(s, 100);
    run(s, 60);
    const phases = { l1: [] as number[], l2: [] as number[], l3: [] as number[] };
    for (let i = 0; i < 600; i++) {
      s.scheduler.tick();
      phases.l1.push(val(s, "current_l1_a"));
      phases.l2.push(val(s, "current_l2_a"));
      phases.l3.push(val(s, "current_l3_a"));
    }
    const l1 = mean(phases.l1);
    const l2 = mean(phases.l2);
    const l3 = mean(phases.l3);
    // 115 kW at 0.9 pf on 400 V: 184 A per phase before the 1 % imbalance.
    expect(l3).toBeGreaterThan(180);
    expect(l3).toBeLessThan(190);
    expect(l1 / l2).toBeGreaterThan(1.015);
    expect(l1 / l2).toBeLessThan(1.025);
    expect(l3 / l2).toBeGreaterThan(1.005);
    expect(l3 / l2).toBeLessThan(1.015);
  });

  test("voltage, power factor and frequency stay on the grid's band", async () => {
    const s = await createStack("electric");
    setLoad(s, 100);
    run(s, 60);
    const v = collect(s, "voltage_l1_v", 1200);
    expect(Math.min(...v)).toBeGreaterThan(395);
    expect(Math.max(...v)).toBeLessThan(405);
    const pf = collect(s, "power_factor", 1200);
    expect(Math.min(...pf)).toBeGreaterThan(0.85);
    expect(Math.max(...pf)).toBeLessThan(0.95);
    const f = collect(s, "frequency_hz", 1200);
    expect(Math.min(...f)).toBeGreaterThan(49.9);
    expect(Math.max(...f)).toBeLessThan(50.1);
  });
});

describe("Utility meter: gas", () => {
  test("gas flow is the bound load plus the 2 m3/h residual, totalized to the hour", async () => {
    const s = await createStack("gas");
    setLoad(s, 10);
    run(s, 60);
    const start = val(s, "totalized_m3");
    const flow = collect(s, "flow_m3h", HOUR);
    const end = val(s, "totalized_m3");
    // One hour at about 12 m3/h totalizes about 12 m3.
    expect(mean(flow)).toBeGreaterThan(11.7);
    expect(mean(flow)).toBeLessThan(12.3);
    expect(end - start).toBeGreaterThan(mean(flow) * 0.995);
    expect(end - start).toBeLessThan(mean(flow) * 1.005);
  });

  test("supply pressure and temperature sit at their nominal values, and the electric channels read zero", async () => {
    const s = await createStack("gas");
    setLoad(s, 10);
    run(s, 60);
    const pressure = collect(s, "gas_pressure_mbar", 600);
    expect(Math.min(...pressure)).toBeGreaterThan(20.5);
    expect(Math.max(...pressure)).toBeLessThan(21.5);
    const temp = collect(s, "gas_temperature_degc", 600);
    expect(Math.min(...temp)).toBeGreaterThan(14.9);
    expect(Math.max(...temp)).toBeLessThan(15.1);
    expect(val(s, "power_kw")).toBe(0);
    expect(val(s, "voltage_l1_v")).toBe(0);
    expect(val(s, "current_l1_a")).toBe(0);
  });

  test("every electrical member of a gas meter reads zero from the first tick", async () => {
    const s = await createStack("gas");
    setLoad(s, 10);
    for (let i = 0; i < 120; i++) {
      s.scheduler.tick();
      for (const member of [
        "power_kw",
        "energy_kwh",
        "demand_kw",
        "power_factor",
        "mean_voltage_v",
        "mean_frequency_hz",
        "frequency_hz",
        "voltage_l2_v",
        "current_l3_a",
      ])
        expect(val(s, member)).toBe(0);
    }
  });
});

describe("Utility meter: current-reporting loads", () => {
  test("an electric meter converts bound line current to power at nominal voltage and base power factor", async () => {
    const s = await createStack("electric", { residual_kw: 0 });
    s.runtime.setMemberValue("consumer-001", "load", 0);
    s.runtime.spawn("utility-meter", 1, {
      assetName: "meter-002",
      parameterOverrides: { residual_kw: 0 },
      inputBindings: { load_current_a: { asset: "consumer-001", member: "load" } },
    });
    setLoad(s, 50);
    run(s, 60);
    const power = s.graph.getNode("meter-002")?.members.get("power_kw")?.value;
    // sqrt(3) x 400 V x 0.9 x 50 A = 31.2 kW, within the residual noise of the meter.
    expect(power).toBeGreaterThan(29);
    expect(power).toBeLessThan(33.5);
  });
});

describe("Utility meter: parameter overrides", () => {
  test("a 480 V, 60 Hz plant reads 480 V and 60 Hz on its grid band, and its currents agree", async () => {
    const s = await createStack("electric", { nominal_voltage_v: 480, nominal_frequency_hz: 60 });
    setLoad(s, 100);
    run(s, 60);
    const v = collect(s, "voltage_l1_v", 1800);
    expect(Math.min(...v)).toBeGreaterThan(470);
    expect(Math.max(...v)).toBeLessThan(490);
    expect(mean(v)).toBeGreaterThan(478);
    expect(mean(v)).toBeLessThan(482);
    const f = collect(s, "frequency_hz", 1800);
    expect(Math.min(...f)).toBeGreaterThan(59.4);
    expect(Math.max(...f)).toBeLessThan(60.6);
    // 115 kW at 0.9 pf on 480 V: 153.7 A, from P = sqrt(3) V I pf
    expect(val(s, "current_l3_a")).toBeGreaterThan(148);
    expect(val(s, "current_l3_a")).toBeLessThan(160);
  });

  test("a sub-zero gas temperature reads below zero", async () => {
    const s = await createStack("gas", { nominal_gas_temperature_degc: -10 });
    setLoad(s, 10);
    run(s, 600);
    const temp = collect(s, "gas_temperature_degc", 600);
    expect(Math.max(...temp)).toBeLessThan(-9.9);
    expect(Math.min(...temp)).toBeGreaterThan(-10.1);
  });

  test("a meter with no residual reads zero with nothing bound, with no noise load", async () => {
    const electric = await createStack("electric", { residual_kw: 0 });
    const gas = await createStack("gas", { residual_m3h: 0 });
    for (const s of [electric, gas]) setLoad(s, 0);
    for (let i = 0; i < 1200; i++) {
      electric.scheduler.tick();
      gas.scheduler.tick();
      expect(val(electric, "power_kw")).toBe(0);
      expect(val(gas, "flow_m3h")).toBe(0);
    }
    expect(val(gas, "totalized_m3")).toBe(0);
  });
});
