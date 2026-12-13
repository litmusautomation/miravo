import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { createGenerator } from "../../../packages/core/src/generators/index.ts";
import { makeCtx } from "../../../packages/core/src/generators/test-ctx.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/heat-substation.asset.yaml",
);
const BOILER_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/hot-water-boiler.asset.yaml",
);
const SEED = 42;
const TICK_MS = 1000;
const EARLY_WEAR_H = 7000;
const DEGRADED_H = 8500;
const ADVANCED_WEAR_H = 9500;
const CRITICAL_H = 9900;
const TICKS_PER_HOUR_AT_10X = 360;

interface Stack {
  readonly bus: ReturnType<typeof createEventBus>;
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly faultEngine: FaultEngine;
  readonly lifecycleEngine: LifecycleEngine;
  readonly id: string;
  readonly triggered: string[];
}

async function createStack(
  seed = SEED,
  timeMultiplier = 10,
  parameterOverrides?: Record<string, number>,
  maxSubsteps?: number,
  boundToBoiler = false,
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(seed), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier, maxSubsteps },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  const id = "sub";
  runtime.spawn("heat-substation", 1, {
    assetName: id,
    parameterOverrides,
    ...(boundToBoiler
      ? { inputBindings: { network_supply_temp: { asset: "plant", member: "supply_temperature" } } }
      : {}),
  });
  if (boundToBoiler) {
    runtime.registerModel(await loadAssetModel(BOILER_PATH));
    runtime.spawn("hot-water-boiler", 1, { assetName: "plant" });
  }
  const triggered: string[] = [];
  bus.on("fault:triggered", (evt) => triggered.push(evt.fault));
  return { bus, graph, runtime, scheduler, faultEngine, lifecycleEngine, id, triggered };
}

function val(s: Stack, member: string, assetId = s.id): number {
  const v = s.graph.getNode(assetId)?.members.get(member)?.value;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${v}`);
  return v;
}

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}

function collect(s: Stack, members: readonly string[], ticks: number): Map<string, number[]> {
  const out = new Map(members.map((m) => [m, [] as number[]]));
  for (let i = 0; i < ticks; i++) {
    s.scheduler.tick();
    for (const m of members) out.get(m)?.push(val(s, m));
  }
  return out;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

function median(a: readonly number[]): number {
  const sorted = [...a].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function trigger(s: Stack, faultName: string, assetId = s.id, modelName = "heat-substation"): void {
  const node = s.graph.getNode(assetId);
  const fault = s.runtime.getModel(modelName)?.faults?.find((f) => f.name === faultName);
  if (!node || !fault) throw new Error(`Fault ${faultName} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

function setStage(s: Stack, stage: string, hours: number): void {
  const node = s.graph.getNode(s.id);
  const model = s.runtime.getModel("heat-substation");
  if (!node || !model) throw new Error("Asset not ready");
  s.lifecycleEngine.restoreAsset(node, model, hours, stage);
}

async function evaluateMember(
  member: string,
  parameters: Record<string, number>,
  memberValues: Record<string, number>,
): Promise<number> {
  const model = await loadAssetModel(MODEL_PATH);
  const def = model.members[member];
  if (def?.kind !== "variable" || !def.generator) throw new Error(`${member} has no generator`);
  const defaults = Object.fromEntries(
    Object.entries(model.parameters ?? {}).map(([name, p]) => [name, Number(p.default)]),
  );
  const value = createGenerator(def.generator, "heat-substation", member).generate(
    makeCtx({
      parameters: { ...defaults, ...parameters },
      memberValues: new Map(Object.entries(memberValues)),
      previousProcessValues: new Map(Object.entries(memberValues)),
    }),
  );
  if (typeof value !== "number") throw new Error(`${member} produced ${String(value)}`);
  return value;
}

describe("Heat substation: degree-day demand and energy-balance flow", () => {
  test("space heating is the design load at the design day, linear in between, zero from 18 degC", async () => {
    const demand = (outdoor: number, params: Record<string, number> = {}): Promise<number> =>
      evaluateMember("space_heating_kw", params, { outdoor_temperature: outdoor });

    expect(await demand(-12)).toBeCloseTo(500, 9);
    expect(await demand(3)).toBeCloseTo(250, 9);
    expect(await demand(17)).toBeCloseTo(500 / 30, 9);
    expect(await demand(18)).toBe(0);
    expect(await demand(30)).toBe(0); // no negative demand above the balance point
    // The balance point stays 18 degC for any design day and load
    const colder = { design_load_kw: 800, design_outdoor_temp_c: -20 };
    expect(await demand(-20, colder)).toBeCloseTo(800, 9);
    expect(await demand(-1, colder)).toBeCloseTo(400, 9);
    expect(await demand(18, colder)).toBe(0);
  });

  test("a 500 kW branch requests 14.33 m³/h at 30 K; a cold supply cannot deliver heat", async () => {
    const request = (load: number, target: number) =>
      evaluateMember(
        "flow_request_m3h",
        {},
        {
          heat_demand_kw: load,
          primary_supply_temp: 90,
          return_target_temp: target,
          control_valve_position: 70,
          run_command: 1,
        },
      );
    expect(await request(500, 60)).toBeCloseTo(500 / (1.163 * 30), 9);
    expect(await request(250, 60)).toBeCloseTo(250 / (1.163 * 30), 9);
    expect(await request(500, 40)).toBeCloseTo(500 / (1.163 * 50), 9);
    const delivery = (supply: number) =>
      evaluateMember(
        "heat_delivered_kw",
        {},
        {
          heat_demand_kw: 500,
          primary_supply_temp: supply,
          return_target_temp: 40,
          primary_flow: 5,
          run_command: 1,
          secondary_supply_setpoint: 50,
          hx_approach_temp: 5,
        },
      );
    expect(await delivery(90)).toBeCloseTo(290.75, 9);
    expect(await delivery(54)).toBe(0);
    expect(await delivery(30)).toBe(0);
  });
});

describe("Heat substation: stopped", () => {
  test("valve closes, flow and delta-T go to zero, secondary cools, network supply stays live", async () => {
    const s = await createStack();
    run(s, 360);
    const energyBefore = val(s, "heat_energy_total");
    expect(energyBefore).toBeGreaterThan(250); // ~1 h at ~350 kW
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 720);

    expect(val(s, "control_valve_position")).toBe(0);
    expect(val(s, "primary_flow")).toBe(0);
    expect(val(s, "delta_t")).toBe(0);
    expect(val(s, "circulation_pump_speed")).toBe(0);
    expect(val(s, "heat_delivered_kw")).toBe(0);
    expect(val(s, "secondary_supply_temp")).toBeLessThan(25);
    expect(val(s, "primary_return_temp")).toBeLessThan(30);
    expect(val(s, "primary_supply_temp")).toBeGreaterThan(85);
    expect(val(s, "heat_energy_total") - energyBefore).toBeLessThan(1);
  });
});

describe("Heat substation: steady operation", () => {
  test("secondary tracks the weather curve and primary delta-T matches the energy balance", async () => {
    const s = await createStack();
    run(s, 2 * TICKS_PER_HOUR_AT_10X);
    const d = collect(
      s,
      [
        "secondary_supply_temp",
        "secondary_supply_setpoint",
        "primary_supply_temp",
        "primary_return_temp",
        "delta_t",
        "primary_flow",
        "heat_delivered_kw",
        "control_valve_position",
        "heat_demand_kw",
      ],
      24 * TICKS_PER_HOUR_AT_10X,
    );
    const col = (name: string): number[] => d.get(name) ?? [];

    const trackingError = col("secondary_supply_temp").map(
      (t, i) => t - (col("secondary_supply_setpoint")[i] ?? 0),
    );
    expect(median(trackingError.map(Math.abs))).toBeLessThan(0.7);
    expect(median(col("delta_t"))).toBeGreaterThan(45);
    expect(median(col("delta_t"))).toBeLessThan(60);

    const supplyMinusReturn = col("delta_t").map(
      (dt, i) => dt - ((col("primary_supply_temp")[i] ?? 0) - (col("primary_return_temp")[i] ?? 0)),
    );
    expect(Math.max(...supplyMinusReturn.map(Math.abs))).toBeLessThan(1);

    // Q = 1.163 kW per m3/h per K: valve-driven flow carries the delivered heat
    const balance = col("primary_flow").map(
      (f, i) => (f * 1.163 * (col("delta_t")[i] ?? 0)) / (col("heat_delivered_kw")[i] ?? 1),
    );
    expect(median(balance)).toBeGreaterThan(0.9);
    expect(median(balance)).toBeLessThan(1.1);

    const demand = col("heat_demand_kw");
    const cutoff = median(demand);
    const hiValve = col("control_valve_position").filter((_, i) => (demand[i] ?? 0) >= cutoff);
    const loValve = col("control_valve_position").filter((_, i) => (demand[i] ?? 0) < cutoff);
    expect(median(hiValve)).toBeGreaterThan(median(loValve) + 3);
  });

  test("design load scales demand and flow; an unbound network supply holds its 92 degC default", async () => {
    const base = await createStack();
    const big = await createStack(SEED, 10, { design_load_kw: 1000 });
    for (const s of [base, big]) run(s, 2 * TICKS_PER_HOUR_AT_10X);
    const members = ["heat_demand_kw", "primary_flow", "primary_supply_temp"];
    const a = collect(base, members, 720);
    const b = collect(big, members, 720);

    const demandRatio =
      median(b.get("heat_demand_kw") ?? []) / median(a.get("heat_demand_kw") ?? []);
    expect(demandRatio).toBeGreaterThan(1.9);
    expect(demandRatio).toBeLessThan(2.1);
    const flowRatio = median(b.get("primary_flow") ?? []) / median(a.get("primary_flow") ?? []);
    expect(flowRatio).toBeGreaterThan(1.8);
    expect(flowRatio).toBeLessThan(2.2);
    // 92 degC default minus 1 K line loss, regardless of load
    expect(median(a.get("primary_supply_temp") ?? [])).toBeGreaterThan(90.5);
    expect(median(a.get("primary_supply_temp") ?? [])).toBeLessThan(91.5);
    expect(median(b.get("primary_supply_temp") ?? [])).toBeCloseTo(
      median(a.get("primary_supply_temp") ?? []),
      0,
    );
  });
});

describe("Heat substation: pipe transport delay from a bound plant supply", () => {
  async function morningStep(delayMin: number): Promise<{
    plant: number[];
    primary: number[];
  }> {
    const s = await createStack(7, 10, { pipe_delay_min: delayMin }, undefined, true);
    const plant: number[] = [];
    const primary: number[] = [];
    s.runtime.setMemberValue("plant", "run_command", false);
    for (let i = 0; i < 4 * TICKS_PER_HOUR_AT_10X + 2000; i++) {
      if (i === 2520) s.runtime.setMemberValue("plant", "run_command", true);
      s.scheduler.tick();
      plant.push(val(s, "supply_temperature", "plant"));
      primary.push(val(s, "primary_supply_temp"));
    }
    return { plant, primary };
  }
  const crossing = (a: readonly number[], level: number): number =>
    a.findIndex((v, i) => i > 2400 && v > level) * 10;

  for (const step of [1, 20]) {
    test(`a small pipe conserves heat across multiple displaced cells per ${step}s step`, async () => {
      const s = await createStack(
        7,
        step,
        { pipe_flow_m3h: 1, pipe_delay_min: 0.5, design_load_kw: 5000 },
        1,
      );
      const inventory = () => {
        let sum = 0;
        for (let i = 1; i <= 6; i++) sum += val(s, `supply_cell_${i}`) + val(s, `return_cell_${i}`);
        return 1.163 * (0.5 / 360) * sum;
      };
      run(s, 1);
      const start = inventory();
      let charge = 0;
      for (let i = 0; i < 300; i++) {
        run(s, 1);
        charge += (val(s, "pipe_charge_kw") * step) / 3600;
        expect(val(s, "primary_supply_temp")).toBeWithin(90, 92.001);
        expect(val(s, "network_return_temp")).toBeWithin(10, 92);
      }
      expect(val(s, "primary_flow")).toBeGreaterThan(20);
      expect(charge).toBeCloseTo(inventory() - start, 7);
    });
  }

  test("primary supply follows the boiler step after pipe_delay_min plus the ~60 s pipe response", async () => {
    const delays: number[] = [];
    for (const delayMin of [4, 12]) {
      const { plant, primary } = await morningStep(delayMin);
      // 64 degC is on the boiler's rise toward 80; the substation sees it 1 K lower
      delays.push(crossing(primary, 63) - crossing(plant, 64));
    }

    const [shortDelay = 0, longDelay = 0] = delays;
    // 4 min = 240 s of dead time, 12 min = 720 s, plus ~50 s to climb mid-step through the pipe lag
    expect(shortDelay).toBeGreaterThanOrEqual(250);
    expect(shortDelay).toBeLessThanOrEqual(340);
    expect(longDelay).toBeGreaterThanOrEqual(730);
    expect(longDelay).toBeLessThanOrEqual(820);
    // The 8 min difference is the delay itself; the pipe response cancels
    expect(longDelay - shortDelay).toBeGreaterThanOrEqual(450);
    expect(longDelay - shortDelay).toBeLessThanOrEqual(510);
  });

  test("the boiler sits cold before start and regulates to its 80 degC setpoint after; the substation settles just below it", async () => {
    const { plant, primary } = await morningStep(6);

    const before = (a: readonly number[]): number => mean(a.slice(2300, 2500));
    const after = (a: readonly number[]): number => mean(a.slice(-100));
    expect(before(plant)).toBeLessThan(60);
    expect(after(plant)).toBeGreaterThan(78);
    expect(after(plant)).toBeLessThan(82);
    expect(after(plant) - after(primary)).toBeGreaterThan(0.3);
    // 1 K line loss plus ~1 K of the boiler's continuing climb that has not arrived yet
    expect(after(plant) - after(primary)).toBeLessThan(3);
  });
});

describe("Heat substation: seasons and weather", () => {
  test("accelerated time shows winter demand far above summer demand", async () => {
    const s = await createStack(SEED, 1000, undefined, 6);
    const winter = collect(
      s,
      ["outdoor_temperature", "heat_demand_kw", "secondary_supply_setpoint", "primary_flow"],
      1200,
    );
    run(s, 14000);
    const summer = collect(
      s,
      ["outdoor_temperature", "heat_demand_kw", "secondary_supply_setpoint", "primary_flow"],
      1200,
    );
    const w = (name: string): number => mean(winter.get(name) ?? []);
    const u = (name: string): number => mean(summer.get(name) ?? []);

    expect(w("outdoor_temperature")).toBeLessThan(3);
    expect(u("outdoor_temperature")).toBeGreaterThan(15);
    expect(w("heat_demand_kw")).toBeGreaterThan(250);
    expect(u("heat_demand_kw")).toBeLessThan(80);
    expect(w("heat_demand_kw")).toBeGreaterThan(u("heat_demand_kw") * 5);
    expect(u("secondary_supply_setpoint")).toBeLessThan(27);
    expect(w("secondary_supply_setpoint")).toBeGreaterThan(42);
    expect(w("primary_flow")).toBeGreaterThan(u("primary_flow") * 4);
  });

  test("outdoor temperature follows a daily cycle: cold before dawn, warm mid-afternoon", async () => {
    const s = await createStack(SEED, 60, undefined, 6);
    const d = collect(s, ["outdoor_temperature"], 72 * 60).get("outdoor_temperature") ?? [];
    const hourOfDay = (i: number): number => Math.floor((i / 60) % 24);
    const dawn = d.filter((_, i) => hourOfDay(i) >= 3 && hourOfDay(i) <= 7);
    const afternoon = d.filter((_, i) => hourOfDay(i) >= 13 && hourOfDay(i) <= 17);

    expect(mean(afternoon) - mean(dawn)).toBeGreaterThan(4);
  });
});

describe("Heat substation: fault signatures", () => {
  const SIGNALS = [
    "hx_approach_temp",
    "secondary_supply_temp",
    "secondary_supply_setpoint",
    "control_valve_position",
    "primary_flow",
    "primary_return_temp",
    "delta_t",
    "heat_demand_kw",
  ];

  test("hx_fouling: approach temp +9 K, delta-T falls, the valve opens for more flow", async () => {
    const s = await createStack(7);
    run(s, 3 * TICKS_PER_HOUR_AT_10X);
    expect(s.graph.getNode(s.id)?.activeFaults.size).toBe(0);
    const before = collect(s, SIGNALS, 120);

    trigger(s, "hx_fouling");
    run(s, 240);
    const during = collect(s, SIGNALS, 120);
    const b = (name: string): number => median(before.get(name) ?? []);
    const f = (name: string): number => median(during.get(name) ?? []);

    expect(f("hx_approach_temp")).toBeGreaterThan(b("hx_approach_temp") + 7);
    expect(f("delta_t")).toBeLessThan(b("delta_t") - 4);
    expect(f("primary_flow")).toBeGreaterThan(b("primary_flow") * 1.04);
    expect(f("control_valve_position")).toBeGreaterThan(b("control_valve_position") + 3);
    expect(f("secondary_supply_setpoint") - f("secondary_supply_temp")).toBeLessThan(2);
  });

  test("valve_stuck: position freezes while demand moves, secondary misses its setpoint", async () => {
    const s = await createStack(7);
    run(s, 3 * TICKS_PER_HOUR_AT_10X);
    const before = collect(s, SIGNALS, 120);

    trigger(s, "valve_stuck");
    run(s, 12);
    const during = collect(s, SIGNALS, 240);
    const valve = during.get("control_valve_position") ?? [];

    expect(Math.min(...valve)).toBeCloseTo(40, 0);
    expect(Math.max(...valve)).toBeCloseTo(40, 0);
    expect(median(before.get("control_valve_position") ?? [])).toBeGreaterThan(44);
    const miss =
      median(during.get("secondary_supply_setpoint") ?? []) -
      median(during.get("secondary_supply_temp") ?? []);
    expect(miss).toBeGreaterThan(2);
    expect(median(during.get("primary_flow") ?? [])).toBeLessThan(
      median(before.get("primary_flow") ?? []) * 0.9,
    );
  });

  test("low_delta_t: return temperature jumps toward supply and flow surges", async () => {
    const s = await createStack(7);
    run(s, 3 * TICKS_PER_HOUR_AT_10X);
    const before = collect(s, SIGNALS, 120);

    trigger(s, "low_delta_t");
    run(s, 60);
    const during = collect(s, SIGNALS, 120);
    const b = (name: string): number => median(before.get(name) ?? []);
    const f = (name: string): number => median(during.get(name) ?? []);

    expect(f("primary_return_temp")).toBeGreaterThan(b("primary_return_temp") + 12);
    expect(f("delta_t")).toBeLessThan(b("delta_t") - 11);
    expect(f("primary_flow")).toBeGreaterThan(b("primary_flow") * 1.3);
    expect(Math.abs(f("secondary_supply_setpoint") - f("secondary_supply_temp"))).toBeLessThan(1);
  });
});

describe("Heat substation: lifecycle and autonomous faults", () => {
  test("heat exchanger approach temperature rises with lifecycle wear", async () => {
    const approach: number[] = [];
    for (const [stage, hours] of [
      ["healthy", 100],
      ["degraded", DEGRADED_H],
      ["critical", CRITICAL_H],
    ] as const) {
      const s = await createStack();
      setStage(s, stage, hours);
      run(s, 2 * TICKS_PER_HOUR_AT_10X);
      approach.push(median(collect(s, ["hx_approach_temp"], 360).get("hx_approach_temp") ?? []));
    }

    expect(approach[1]).toBeGreaterThan((approach[0] ?? 0) + 1.5);
    expect(approach[2]).toBeGreaterThan((approach[1] ?? 0) + 2.5);
  });

  test("stage-gated faults fire in their stage and stay silent while healthy", async () => {
    const armed = [
      ["hx_fouling", "early_wear", EARLY_WEAR_H],
      ["valve_stuck", "degraded", DEGRADED_H],
      ["low_delta_t", "advanced_wear", ADVANCED_WEAR_H],
    ] as const;

    for (const [fault, stage, hours] of armed) {
      const s = await createStack(SEED, 60);
      setStage(s, stage, hours);
      run(s, 480);
      expect(s.triggered).toContain(fault);
    }

    const healthy = await createStack(SEED, 60);
    run(healthy, 480);
    expect(healthy.triggered).toEqual([]);
  });
});

describe("Heat substation: determinism", () => {
  test("same seed gives identical series; a different seed diverges", async () => {
    const trace = async (seed: number): Promise<number[]> => {
      const s = await createStack(seed);
      return collect(s, ["heat_demand_kw"], 400).get("heat_demand_kw") ?? [];
    };

    const a = await trace(11);
    expect(await trace(11)).toEqual(a);
    expect(await trace(12)).not.toEqual(a);
  });
});

describe("Heat substation: shared_weather", () => {
  test("a follower reads the city's outdoor temperature; an independent substation has its own weather", async () => {
    const city = await createStack(SEED, 10);
    const bound = { weather_outdoor_temp: { asset: city.id, member: "outdoor_temperature" } };
    city.runtime.spawn("heat-substation", 1, {
      assetName: "follower",
      parameterOverrides: { shared_weather: 1 },
      inputBindings: bound,
    });
    city.runtime.spawn("heat-substation", 1, { assetName: "independent" });
    run(city, 1800);

    let followerGap = 0;
    let independentGap = 0;
    for (let i = 0; i < 6 * 360; i++) {
      city.scheduler.tick();
      const weather = val(city, "outdoor_temperature");
      followerGap = Math.max(
        followerGap,
        Math.abs(val(city, "outdoor_temperature", "follower") - weather),
      );
      independentGap = Math.max(
        independentGap,
        Math.abs(val(city, "outdoor_temperature", "independent") - weather),
      );
    }
    expect(followerGap).toBeLessThan(1.5);
    expect(independentGap).toBeGreaterThan(2.5);
  });
});
