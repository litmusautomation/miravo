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
 * Physical realism validation for the curing-room model.
 *
 * Loads the built-in curing room through the engine pipeline with a stub plant that supplies the
 * hall temperature, chilled water and rack count through its input ports, and asserts the room
 * against its heat balance: envelope loss to the hall, heater and cooling PI control, cure exotherm,
 * fan heat, door exchange, faults and the excursion alarm.
 *
 * Run: bun test tests/validation/physical/curing-room-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/curing-room.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;
const HOUR = 3600;

const PLANT = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "plant" },
  members: {
    hall_temp: { kind: "variable", data_type: "Double", access: "readwrite", default: 22 },
    chilled_water_temp: { kind: "variable", data_type: "Double", access: "readwrite", default: 7 },
    racks: { kind: "variable", data_type: "Double", access: "readwrite", default: 12 },
  },
});

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly faultEngine: FaultEngine;
  readonly bus: ReturnType<typeof createEventBus>;
  readonly model: Awaited<ReturnType<typeof loadAssetModel>>;
  readonly id: string;
}

interface StackOptions {
  readonly parameterOverrides?: Readonly<Record<string, number>>;
  readonly bindInputs?: boolean;
  readonly seed?: number;
}

async function createStack(options: StackOptions = {}): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(
    bus,
    graph,
    createSeededRNG(options.seed ?? SEED),
    lifecycleEngine,
    faultEngine,
  );
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(PLANT);
  runtime.spawn("plant", 1, { assetName: "plant-001" });
  const inputBindings =
    options.bindInputs === false
      ? undefined
      : {
          ambient_temp: { asset: "plant-001", member: "hall_temp" },
          chilled_water_supply_temp: { asset: "plant-001", member: "chilled_water_temp" },
          racks_held: { asset: "plant-001", member: "racks" },
        };
  runtime.spawn("curing-room", 1, {
    assetName: "room-001",
    parameterOverrides: options.parameterOverrides ?? {},
    inputBindings,
  });
  const id = "room-001";
  return { graph, runtime, scheduler, faultEngine, bus, model, id };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function setPlant(s: Stack, member: string, value: number): void {
  s.runtime.setMemberValue("plant-001", member, value);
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

function trigger(s: Stack, faultName: string): void {
  const node = s.graph.getNode(s.id);
  const fault = s.model.faults?.find((f) => f.name === faultName);
  if (!node || !fault) throw new Error(`Fault ${faultName} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

describe("Curing room: held setpoint", () => {
  test("boots on the 30 degC setpoint with the heater carrying the envelope loss", async () => {
    const s = await createStack();
    run(s, 600);
    const air = collect(s, "air_temperature", 1800);
    for (const t of air) {
      expect(t).toBeGreaterThan(29.8);
      expect(t).toBeLessThan(30.2);
    }
    const sensor = collect(s, "room_temperature", 600);
    expect(mean(sensor)).toBeGreaterThan(29.8);
    expect(mean(sensor)).toBeLessThan(30.2);
    // Envelope loss 0.25 kW/K x 8 K = 2 kW, less 1.2 kW of cure exotherm and fan heat: about 0.8 kW
    // of heater on the 6 kW element, so 10-30 % command.
    const heater = mean(collect(s, "heater_command_pct", 600));
    expect(heater).toBeGreaterThan(10);
    expect(heater).toBeLessThan(30);
    expect(val(s, "cooling_valve_pct")).toBeLessThan(10);
    expect(val(s, "running")).toBe(1);
  });

  test("with a 22 degC hall the 22 degC room needs cooling, not heat", async () => {
    const s = await createStack({ parameterOverrides: { setpoint_c: 22 } });
    run(s, 3 * HOUR);
    const room = collect(s, "room_temperature", 1200);
    expect(mean(room)).toBeGreaterThan(21.5);
    expect(mean(room)).toBeLessThan(22.5);
    expect(mean(collect(s, "cooling_delivered_kw", 600))).toBeGreaterThan(0.5);
    expect(mean(collect(s, "heater_output_kw", 600))).toBeLessThan(0.3);
  });

  test("a hot hall (35 degC) is held to setpoint by cooling, within the coil's 8 kW", async () => {
    const s = await createStack({ parameterOverrides: { setpoint_c: 22 } });
    setPlant(s, "hall_temp", 35);
    run(s, 3 * HOUR);
    const room = collect(s, "room_temperature", 1200);
    expect(mean(room)).toBeGreaterThan(21.2);
    expect(mean(room)).toBeLessThan(22.8);
    // Envelope gain 0.25 x 13 K = 3.3 kW plus 1.2 kW of cure and fan heat: about 4.5 kW of cooling.
    const cooling = mean(collect(s, "cooling_delivered_kw", 600));
    expect(cooling).toBeGreaterThan(3.5);
    expect(cooling).toBeLessThan(8);
    expect(val(s, "heater_output_kw")).toBeLessThan(0.1);
    // Power is the cooling duty over the coefficient of performance (3.0), plus the 0.54 kW fan.
    const power = mean(collect(s, "power_draw", 600));
    const coolingNow = mean(collect(s, "cooling_delivered_kw", 600));
    expect(power - coolingNow / 3).toBeGreaterThan(0.4);
    expect(power - coolingNow / 3).toBeLessThan(0.7);
  });

  test("chilled-water mode keeps the compressor off the room's power: the coil load moves power_draw by nothing", async () => {
    const local = await createStack({ parameterOverrides: { setpoint_c: 22 } });
    const central = await createStack({
      parameterOverrides: { setpoint_c: 22, chilled_water_mode: 1 },
    });
    for (const s of [local, central]) {
      setPlant(s, "hall_temp", 22);
      run(s, 2 * HOUR);
    }
    const quietCooling = mean(collect(central, "cooling_delivered_kw", 300));
    const quietPower = mean(collect(central, "power_draw", 300));
    for (const s of [local, central]) {
      setPlant(s, "hall_temp", 35);
      run(s, 3 * HOUR);
    }
    const coilRise = mean(collect(central, "cooling_delivered_kw", 600)) - quietCooling;
    expect(coilRise).toBeGreaterThan(3);
    const centralDelta = mean(collect(central, "power_draw", 600)) - quietPower;
    const localCooling = mean(collect(local, "cooling_delivered_kw", 600));
    const localPower = mean(collect(local, "power_draw", 600));
    // No compressor: only the fan, heater and cure fan heat change, far below coilRise / COP (>1 kW).
    expect(Math.abs(centralDelta)).toBeLessThan(0.3);
    expect(localPower - mean(collect(central, "power_draw", 600))).toBeGreaterThan(
      (localCooling / 3) * 0.9,
    );
  });

  test("with the chilled water lost, the coil still demands cooling while it delivers none", async () => {
    const s = await createStack({ parameterOverrides: { setpoint_c: 22 } });
    setPlant(s, "hall_temp", 30);
    run(s, 2 * HOUR);
    // at the 7 degC design supply, demand is what the coil delivers, within the sensor noise
    const served = mean(collect(s, "cooling_demand_kw", 300));
    expect(served).toBeGreaterThan(1);
    const delivered = mean(collect(s, "cooling_delivered_kw", 300));
    expect(Math.abs(served - delivered) / served).toBeLessThan(0.1);
    // a stopped chiller: the water warms toward the hall, the coil delivers next to nothing, the valve opens wider
    setPlant(s, "chilled_water_temp", 25);
    run(s, HOUR);
    expect(mean(collect(s, "cooling_delivered_kw", 300))).toBeLessThan(0.1);
    expect(mean(collect(s, "cooling_demand_kw", 300))).toBeGreaterThan(served);
  });

  test("the rack count is the bound hold's units, and falls back to racks_default unbound", async () => {
    const bound = await createStack();
    setPlant(bound, "racks", 20);
    run(bound, 5);
    expect(val(bound, "racks_occupied")).toBe(20);
    expect(val(bound, "cure_heat_kw")).toBeCloseTo(1, 6);

    const unbound = await createStack({ bindInputs: false });
    run(unbound, 5);
    expect(val(unbound, "racks_occupied")).toBe(12);
  });

  test("cure exotherm adds to the cooling duty one for one with the racks", async () => {
    // Hall at setpoint, so the envelope is in balance: the cure exotherm must be taken out by cooling.
    const light = await createStack();
    setPlant(light, "hall_temp", 30);
    setPlant(light, "racks", 0);
    run(light, 2 * HOUR);
    const lightCooling = mean(collect(light, "cooling_delivered_kw", 600));

    const heavy = await createStack();
    setPlant(heavy, "hall_temp", 30);
    setPlant(heavy, "racks", 40);
    run(heavy, 2 * HOUR);
    const heavyCooling = mean(collect(heavy, "cooling_delivered_kw", 600));

    // 40 racks at 0.05 kW each is 2 kW of exotherm.
    expect(heavyCooling - lightCooling).toBeGreaterThan(1.6);
    expect(heavyCooling - lightCooling).toBeLessThan(2.4);
  });

  test("the circulation fan holds the racks within about half a kelvin", async () => {
    const s = await createStack();
    run(s, 600);
    const spread = collect(s, "temperature_spread_k", 1200);
    expect(mean(spread)).toBeGreaterThan(0.25);
    expect(mean(spread)).toBeLessThan(0.7);
    expect(val(s, "circulation_fan_running")).toBe(1);
    expect(mean(collect(s, "circulation_fan_speed", 300))).toBeGreaterThan(85);
  });
});

describe("Curing room: faults", () => {
  test("a heater failure sags the room slowly, not in minutes", async () => {
    const s = await createStack();
    run(s, 600);
    const before = val(s, "air_temperature");
    trigger(s, "heater_failure");
    run(s, 300);
    expect(mean(collect(s, "heater_output_kw", 60))).toBeLessThan(0.1);
    run(s, HOUR - 360);
    const drop = before - val(s, "air_temperature");
    // Net loss about 0.9 kW against 2500 kJ/K: 1.2 K/h at first, so a drop of 0.1-2 K in the first hour.
    expect(drop).toBeGreaterThan(0.1);
    expect(drop).toBeLessThan(2);
  });

  test("a door left open admits hall air and counts the opening", async () => {
    const s = await createStack();
    setPlant(s, "hall_temp", 35);
    run(s, 600);
    trigger(s, "door_left_open");
    run(s, 300);
    expect(val(s, "door_open")).toBe(1);
    expect(val(s, "door_open_count")).toBeGreaterThanOrEqual(1);
    expect(val(s, "door_heat_kw")).toBeGreaterThan(0);
    run(s, 2400);
    expect(val(s, "door_open")).toBe(0);
  });

  test("a sensor drift reads the room 1.5 K high while the alarm stays clear", async () => {
    const s = await createStack();
    run(s, 600);
    trigger(s, "room_sensor_drift");
    run(s, 2000);
    expect(val(s, "room_temperature")).toBeGreaterThan(30.8);
    expect(val(s, "excursion_alarm")).toBe(0);
  });

  test("a lost heater plus a cold hall trips the excursion alarm once and clears on recovery", async () => {
    const s = await createStack();
    setPlant(s, "hall_temp", 5);
    run(s, 600);
    trigger(s, "heater_failure");
    let alarmed = false;
    for (let i = 0; i < 6 * HOUR && !alarmed; i++) {
      s.scheduler.tick();
      alarmed = val(s, "excursion_alarm") === 1;
    }
    expect(alarmed).toBe(true);
    expect(val(s, "excursion_count")).toBe(1);
    expect(val(s, "temperature_deviation_k")).toBeGreaterThan(2);

    setPlant(s, "hall_temp", 22);
    run(s, 8 * HOUR);
    expect(val(s, "excursion_alarm")).toBe(0);
    expect(val(s, "excursion_count")).toBe(1);
  });

  test("energy_total integrates power_draw", async () => {
    const s = await createStack();
    run(s, 600);
    const e0 = val(s, "energy_total");
    const power = mean(collect(s, "power_draw", HOUR));
    const e1 = val(s, "energy_total");
    expect(e1 - e0).toBeGreaterThan(power * 0.98);
    expect(e1 - e0).toBeLessThan(power * 1.02);
  });
});

describe("Curing room: readings hold the parameter ranges", () => {
  test("a 24 kW heater in a cold hall delivers its full 24 kW, not the old 20 kW clip", async () => {
    const s = await createStack({
      parameterOverrides: {
        heater_capacity_kw: 24,
        envelope_ua_kw_k: 0.9,
        thermal_mass_kj_k: 9000,
      },
    });
    setPlant(s, "hall_temp", -10);
    run(s, 900);
    expect(val(s, "heater_command_pct")).toBeGreaterThan(99);
    expect(val(s, "heater_output_kw")).toBeGreaterThan(23.5);
    expect(val(s, "heater_output_kw")).toBeLessThanOrEqual(24);
  });

  test("a 200 kW heater against a 5 kW/K envelope reads its heater, loss and power draw in full", async () => {
    const s = await createStack({
      parameterOverrides: { heater_capacity_kw: 200, envelope_ua_kw_k: 5, setpoint_c: 40 },
    });
    setPlant(s, "hall_temp", 0);
    run(s, 300);
    expect(val(s, "heater_output_kw")).toBeGreaterThan(195);
    expect(val(s, "envelope_loss_kw")).toBeLessThan(-100);
    expect(val(s, "power_draw")).toBeGreaterThan(200);
  });

  test("a 100 kW coil against a hot hall delivers its full cooling, not the old 30 kW clip", async () => {
    const s = await createStack({
      parameterOverrides: { cooling_capacity_kw: 100, envelope_ua_kw_k: 5, setpoint_c: 15 },
    });
    setPlant(s, "hall_temp", 40);
    run(s, 900);
    expect(val(s, "cooling_valve_pct")).toBeGreaterThan(99);
    expect(val(s, "cooling_delivered_kw")).toBeGreaterThan(90);
  });
});
