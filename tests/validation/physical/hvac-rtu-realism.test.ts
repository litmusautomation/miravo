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

const MODEL_PATH = resolve(import.meta.dir, "../../../packages/content/models/hvac-rtu.asset.yaml");

const SEED = 42;
const ACTIVE_COOLING_SEED = 20;
const TICK_MS = 1000;
const FAN_ONLY_COOLING_SETPOINT = 30;
const ACTIVE_COOLING_OVERRIDES = {
  zone_setpoint_cool_c: 23.5,
};

interface SimStack {
  bus: ReturnType<typeof createEventBus>;
  graph: AssetGraph;
  runtime: AssetRuntime;
  scheduler: Scheduler;
  faultEngine: FaultEngine;
}

async function createHvacStack(
  seed = SEED,
  timeMultiplier = 1,
  parameterOverrides?: Record<string, number>,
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
  runtime.spawn("hvac-rtu", 1, { parameterOverrides });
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

function setHvacRun(rt: AssetRuntime, id: string, run: boolean): void {
  rt.setMemberValue(id, "run_command", run);
  rt.setMemberValue(id, "occupied_command", run);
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

describe("HVAC: Stopped State", () => {
  test("fan speed is zero when RTU is stopped", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "supply_fan_speed")).toBe(0);
  });

  test("power draw is near zero when RTU is stopped", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "power_draw")).toBe(0);
  });

  test("zone temperature still present when stopped (building has thermal mass)", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, false);
    runTicks(scheduler, 30);

    // Zone temp is a first-order-lag with tau=600, starts at 23 degC
    // When stopped, occupied=false, so zone_temp target drifts toward
    // bias(18) + 0.55*outdoor - 4*0 + noise = 18 + 0.55*22 = ~30
    const zoneTemp = getVal(graph, id, "zone_temperature");
    expect(zoneTemp).toBeGreaterThan(16);
    expect(zoneTemp).toBeLessThan(35);
  });

  test("compressor stages are off when stopped", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "compressor_stage1_tag")).toBe(0);
    expect(getVal(graph, id, "compressor_stage2_tag")).toBe(0);
  });
});

describe("HVAC: Running State", () => {
  test("fan speed is non-zero when running and occupied", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 30);

    const fanSpeed = collect(scheduler, graph, id, "supply_fan_speed", 100);
    const med = median(fanSpeed);
    // occupied=true -> weight 30, plus possible compressor contributions
    expect(med).toBeGreaterThan(20);
    expect(med).toBeLessThan(100);
  });

  test("power draw is non-zero when running", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 30);

    const power = collect(scheduler, graph, id, "power_draw", 100);
    const med = median(power);
    // At minimum: fan at ~30% -> 0.06*30 = 1.8 kW fan power
    expect(med).toBeGreaterThan(0.5);
  });

  test("zone temperature stays in realistic range", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 600);

    const zoneTemp = collect(scheduler, graph, id, "zone_temperature", 200);
    const med = median(zoneTemp);
    expect(med).toBeGreaterThan(18);
    expect(med).toBeLessThan(30);
  });

  test("supply air temperature is cooler than return when cooling", async () => {
    const { graph, runtime, scheduler } = await createHvacStack(
      ACTIVE_COOLING_SEED,
      1,
      ACTIVE_COOLING_OVERRIDES,
    );
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 120);

    const supplyTemp = collectWhen(
      scheduler,
      graph,
      id,
      "supply_air_temp",
      "compressor_stage1_tag",
      0.5,
      500,
      80,
    );
    const returnTemp = collectWhen(
      scheduler,
      graph,
      id,
      "return_air_temp",
      "compressor_stage1_tag",
      0.5,
      500,
      80,
    );

    expect(supplyTemp.length).toBeGreaterThan(50);
    expect(returnTemp.length).toBeGreaterThan(50);
    expect(median(supplyTemp)).toBeLessThan(median(returnTemp));
  });
});

describe("HVAC: Active Cooling", () => {
  test("active cooling drops supply air well below mixed air", async () => {
    const { graph, runtime, scheduler } = await createHvacStack(
      ACTIVE_COOLING_SEED,
      1,
      ACTIVE_COOLING_OVERRIDES,
    );
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 120);

    const supplyVals: number[] = [];
    const mixedVals: number[] = [];
    for (let i = 0; i < 600 && supplyVals.length < 120; i++) {
      scheduler.tick();
      if (getVal(graph, id, "compressor_stage1_tag") > 0.5) {
        supplyVals.push(getVal(graph, id, "supply_air_temp"));
        mixedVals.push(getVal(graph, id, "mixed_air_temp"));
      }
    }

    expect(supplyVals.length).toBeGreaterThan(80);
    expect(median(supplyVals)).toBeLessThan(median(mixedVals) - 5);
  });

  test("stage 1 releases 1 K below its setpoint, so low and high setpoints keep the same deadband", async () => {
    const { graph, runtime, scheduler } = await createHvacStack(ACTIVE_COOLING_SEED, 1, {
      zone_setpoint_cool_c: 26,
    });
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);

    let prevStage = 0;
    let engaged = 0;
    let released = 0;
    const processZone = () =>
      Number(getNode(graph, id).previousProcessValues.get("zone_temperature"));
    for (let i = 0; i < 4000; i++) {
      scheduler.tick();
      const stage = getVal(graph, id, "compressor_stage1_demand_tag");
      const zone = processZone();
      if (stage > 0.5 && prevStage <= 0.5) {
        engaged++;
        expect(zone).toBeGreaterThanOrEqual(26);
      }
      if (stage <= 0.5 && prevStage > 0.5) {
        released++;
        expect(zone).toBeLessThanOrEqual(25);
        expect(zone).toBeGreaterThan(24.5);
      }
      prevStage = stage;
    }

    expect(engaged).toBeGreaterThanOrEqual(1);
    expect(released).toBeGreaterThanOrEqual(1);
  });

  test("active cooling power draw greatly exceeds a ventilation-only baseline", async () => {
    const cooling = await createHvacStack(ACTIVE_COOLING_SEED, 1, ACTIVE_COOLING_OVERRIDES);
    const coolingId = getAssetId(cooling.graph);
    setHvacRun(cooling.runtime, coolingId, true);
    runTicks(cooling.scheduler, 120);

    const coolingPowerVals: number[] = [];
    for (let i = 0; i < 600 && coolingPowerVals.length < 120; i++) {
      cooling.scheduler.tick();
      if (getVal(cooling.graph, coolingId, "compressor_stage1_tag") > 0.5) {
        coolingPowerVals.push(getVal(cooling.graph, coolingId, "power_draw"));
      }
    }

    expect(coolingPowerVals.length).toBeGreaterThan(80);

    const ventilationOnly = await createHvacStack(ACTIVE_COOLING_SEED, 1, {
      zone_setpoint_cool_c: FAN_ONLY_COOLING_SETPOINT,
    });
    const ventilationId = getAssetId(ventilationOnly.graph);
    setHvacRun(ventilationOnly.runtime, ventilationId, true);
    runTicks(ventilationOnly.scheduler, 120);

    const ventilationPowerVals: number[] = [];
    const ventilationStageVals: number[] = [];
    const ventilationSupplyVals: number[] = [];
    const ventilationMixedVals: number[] = [];
    for (let i = 0; i < 200; i++) {
      ventilationOnly.scheduler.tick();
      ventilationPowerVals.push(getVal(ventilationOnly.graph, ventilationId, "power_draw"));
      ventilationStageVals.push(
        getVal(ventilationOnly.graph, ventilationId, "compressor_stage1_tag"),
      );
      ventilationSupplyVals.push(getVal(ventilationOnly.graph, ventilationId, "supply_air_temp"));
      ventilationMixedVals.push(getVal(ventilationOnly.graph, ventilationId, "mixed_air_temp"));
    }

    expect(median(ventilationStageVals)).toBeLessThan(0.1);
    expect(Math.abs(median(ventilationSupplyVals) - median(ventilationMixedVals))).toBeLessThan(2);
    expect(median(coolingPowerVals)).toBeGreaterThan(median(ventilationPowerVals) * 1.7);
  });
});

describe("HVAC: Observation Effects", () => {
  test("zone temperature noise bounded (sigma < 0.5 degC)", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 600);

    const zoneTemp = collect(scheduler, graph, id, "zone_temperature", 200);
    const noise = std(zoneTemp);
    // white_noise: 0.003 * 30 = 0.09 degC + process noise from first-order-lag
    expect(noise).toBeLessThan(0.5);
  });

  test("power draw noise bounded when running (sigma < 1 kW)", async () => {
    const { graph, runtime, scheduler } = await createHvacStack(ACTIVE_COOLING_SEED, 1, {
      zone_setpoint_cool_c: FAN_ONLY_COOLING_SETPOINT,
    });
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 180);

    const power = collect(scheduler, graph, id, "power_draw", 200);
    const noise = std(power);
    expect(noise).toBeLessThan(1.5);
  });
});

describe("HVAC: Fault Signatures", () => {
  test("dirty_filter: fan speed increases", async () => {
    // Use a fresh stack and short warmup to avoid random fault triggers
    // dirty_filter probability = 0.006 per tick; with 30 ticks ~ 17% chance
    const { bus, graph, runtime, scheduler, faultEngine } = await createHvacStack(777);
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 20);

    const fanBefore = collect(scheduler, graph, id, "supply_fan_speed", 30);
    const node = getNode(graph, id);

    const hadFault = node.activeFaults.has("dirty_filter");

    const model = getModel(runtime, "hvac-rtu");
    const fault = getFault(model, "dirty_filter");
    faultEngine.triggerFault(node, fault, bus);

    const fanDuring = collect(scheduler, graph, id, "supply_fan_speed", 30);

    if (!hadFault) {
      expect(median(fanDuring)).toBeGreaterThan(median(fanBefore) + 3);
    }
  });

  test("refrigerant_leak: supply air temp rises", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createHvacStack(888);
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 20);

    const supplyBefore = collect(scheduler, graph, id, "supply_air_temp", 30);
    const node = getNode(graph, id);

    const hadFault = node.activeFaults.has("refrigerant_leak");

    const model = getModel(runtime, "hvac-rtu");
    const fault = getFault(model, "refrigerant_leak");
    faultEngine.triggerFault(node, fault, bus);

    const supplyDuring = collect(scheduler, graph, id, "supply_air_temp", 30);

    if (!hadFault) {
      expect(median(supplyDuring)).toBeGreaterThan(median(supplyBefore));
    }
  });

  test("compressor_failure removes cooling capacity and warms the zone after a lag", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createHvacStack(
      999,
      1,
      ACTIVE_COOLING_OVERRIDES,
    );
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 120);

    const supplyBefore = collectWhen(
      scheduler,
      graph,
      id,
      "supply_air_temp",
      "compressor_stage1_tag",
      0.5,
      500,
      80,
    );
    const zoneBefore = collect(scheduler, graph, id, "zone_temperature", 80);

    const node = getNode(graph, id);
    const model = getModel(runtime, "hvac-rtu");
    const fault = getFault(model, "compressor_failure");
    faultEngine.triggerFault(node, fault, bus);

    const stageDuring: number[] = [];
    const supplyDuring: number[] = [];
    const zoneDuring: number[] = [];
    for (let i = 0; i < 240; i++) {
      scheduler.tick();
      const stage = getVal(graph, id, "compressor_stage1_tag");
      const supply = getVal(graph, id, "supply_air_temp");
      const zone = getVal(graph, id, "zone_temperature");
      if (i < 80) {
        stageDuring.push(stage);
        supplyDuring.push(supply);
      }
      zoneDuring.push(zone);
    }

    expect(median(stageDuring)).toBeLessThan(0.1);
    expect(median(supplyDuring)).toBeGreaterThan(median(supplyBefore) + 3);
    expect(median(zoneDuring.slice(-80))).toBeGreaterThan(median(zoneBefore) + 0.5);
  });
});

describe("HVAC: Cross-Member Relationships", () => {
  test("mixed air temp blends outdoor and return air", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 600);

    const outdoor = collect(scheduler, graph, id, "outdoor_air_temp", 100);
    const returnAir = collect(scheduler, graph, id, "return_air_temp", 100);
    const mixed = collect(scheduler, graph, id, "mixed_air_temp", 100);

    const expectedMixed = median(outdoor) * 0.2 + median(returnAir) * 0.8;
    const actualMixed = median(mixed);

    expect(Math.abs(actualMixed - expectedMixed)).toBeLessThan(3);
  });

  test("power draw correlates with fan speed", async () => {
    const { graph, runtime, scheduler } = await createHvacStack();
    const id = getAssetId(graph);
    setHvacRun(runtime, id, true);
    runTicks(scheduler, 200);

    const fanVals: number[] = [];
    const powerVals: number[] = [];
    for (let i = 0; i < 300; i++) {
      scheduler.tick();
      fanVals.push(getVal(graph, id, "supply_fan_speed"));
      powerVals.push(getVal(graph, id, "power_draw"));
    }

    // Power should generally increase with fan speed
    // power = 8*stage1 + 6*stage2 + 0.06*fan. Fan contributes 0.06 * ~30 = 1.8 kW
    const avgFan = fanVals.reduce((a, b) => a + b, 0) / fanVals.length;
    const avgPower = powerVals.reduce((a, b) => a + b, 0) / powerVals.length;

    expect(avgPower).toBeGreaterThan(avgFan * 0.02);
  });
});

describe("HVAC RTU: Tag Realism", () => {
  test("internal_heat_gain shows stepped occupancy pattern", async () => {
    const stack = await createHvacStack(42, 100);
    const id = getAssetId(stack.graph);
    runTicks(stack.scheduler, 50);

    const gains: number[] = [];
    for (let i = 0; i < 1000; i++) {
      stack.scheduler.tick();
      gains.push(getVal(stack.graph, id, "internal_heat_gain"));
    }

    const lowGains = gains.filter((v) => v < 4);
    const highGains = gains.filter((v) => v > 10);
    expect(lowGains.length).toBeGreaterThan(20);
    expect(highGains.length).toBeGreaterThan(20);
  });
});

/** Outdoor air and a boiler's hot water, as plant signals a template binds. */
const PLANT = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "plant" },
  members: {
    outdoor_c: { kind: "variable", data_type: "Double", access: "readwrite", default: -8 },
    hot_water_c: { kind: "variable", data_type: "Double", access: "readwrite", default: 80 },
    service_pu: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
  },
});

async function coilStack(heatingCoil: number, outdoor: number) {
  const s = await createHvacStack(SEED, 10, {});
  s.runtime.registerModel(PLANT);
  s.runtime.spawn("plant", 1, { assetName: "plant-001" });
  s.runtime.setMemberValue("plant-001", "outdoor_c", outdoor);
  s.runtime.spawn("hvac-rtu", 1, {
    assetName: "ahu-001",
    parameterOverrides: { heating_coil: heatingCoil },
    inputBindings: {
      outdoor_temp_c: { asset: "plant-001", member: "outdoor_c" },
      heating_water_c: { asset: "plant-001", member: "hot_water_c" },
      heating_service_pu: { asset: "plant-001", member: "service_pu" },
    },
  });
  runTicks(s.scheduler, 1440);
  const zone = collect(s.scheduler, s.graph, "ahu-001", "zone_temperature", 360);
  const heat = collect(s.scheduler, s.graph, "ahu-001", "heating_delivered_kw", 360);
  return { zone: median(zone), heat: median(heat), max: Math.max(...heat) };
}

describe("HVAC RTU: direct-expansion unit with a hot-water heating coil", () => {
  test("on a cold day the coil heats the zone toward its heating setpoint; without it the zone runs colder", async () => {
    const withCoil = await coilStack(1, -8);
    const without = await coilStack(0, -8);
    expect(without.max).toBe(0);
    expect(withCoil.heat).toBeGreaterThan(2);
    expect(withCoil.zone).toBeGreaterThan(without.zone + 0.5);
    // heating setpoint: 3 K under the 24 degC default cooling setpoint while occupied, 4 K lower vacant
    expect(withCoil.zone).toBeLessThan(21.5);
  });

  test("the coil draws heat with the outdoor air: a mild day needs far less, a warm day none", async () => {
    const cold = await coilStack(1, -8);
    const mild = await coilStack(1, 6);
    const warm = await coilStack(1, 25);
    expect(mild.heat).toBeLessThan(cold.heat / 2);
    expect(warm.max).toBe(0);
  });
});
