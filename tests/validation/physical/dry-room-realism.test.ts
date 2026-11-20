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

const MODEL_PATH = resolve(import.meta.dir, "../../../packages/content/models/dry-room.asset.yaml");
const SEED = 1;
const TICK_MS = 1000;
const HOUR = 3600 / 10;

interface Stack {
  readonly bus: ReturnType<typeof createEventBus>;
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly faultEngine: FaultEngine;
  readonly id: string;
  readonly triggered: string[];
}

async function createStack(
  seed = SEED,
  timeMultiplier = 10,
  parameterOverrides?: Record<string, number>,
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(seed), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "site" },
      members: {
        outdoor_dew: { kind: "variable", data_type: "Double", access: "readwrite", default: 10 },
        staffing: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
        door_discipline: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
        chilled_water: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
      },
    }),
  );
  runtime.spawn("site", 1, { assetName: "site-001" });
  runtime.spawn("dry-room", 1, {
    assetName: "dry-001",
    parameterOverrides,
    inputBindings: {
      makeup_dewpoint: { asset: "site-001", member: "outdoor_dew" },
      occupancy_pu: { asset: "site-001", member: "staffing" },
      door_activity_pu: { asset: "site-001", member: "door_discipline" },
      cooling_available: { asset: "site-001", member: "chilled_water" },
    },
  });
  const triggered: string[] = [];
  bus.on("fault:triggered", (evt) => triggered.push(evt.fault));
  return { bus, graph, runtime, scheduler, faultEngine, id: "dry-001", triggered };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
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

function median(a: readonly number[]): number {
  const sorted = [...a].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function trigger(s: Stack, faultName: string): void {
  const node = s.graph.getNode(s.id);
  const fault = s.runtime.getModel("dry-room")?.faults?.find((f) => f.name === faultName);
  if (!node || !fault) throw new Error(`Fault ${faultName} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

function setSite(s: Stack, member: string, value: number): void {
  s.runtime.setMemberValue("site-001", member, value);
}

function dewMedian(s: Stack, ticks: number): number {
  return median(collect(s, ["room_dew_point"], ticks).get("room_dew_point") ?? []);
}

describe("Dry room: steady state at the target dew point", () => {
  test("room dew point holds -50 degC (39 ppm) with a -57 degC supply, 110 degC regeneration and positive pressure", async () => {
    const s = await createStack();
    run(s, 2 * HOUR);
    const d = collect(
      s,
      [
        "room_dew_point",
        "room_moisture_ppm",
        "supply_dew_point",
        "regen_air_temperature",
        "regen_heater_power_kw",
        "supply_airflow",
        "air_changes_per_hour",
        "room_pressure",
        "room_temperature",
        "wheel_rpm",
        "power_draw",
        "dew_point_alarm",
      ],
      5 * HOUR,
    );

    const dew = d.get("room_dew_point") ?? [];
    expect(Math.abs(median(dew) - -50)).toBeLessThan(1.5);
    expect(Math.max(...dew)).toBeLessThan(-30);
    expect(Math.max(...dew)).toBeGreaterThan(-47);
    // 39 ppm at -50 degC (saturation vapor pressure over ice), 127 ppm at -40
    const ppm = median(d.get("room_moisture_ppm") ?? []);
    expect(ppm).toBeGreaterThan(30);
    expect(ppm).toBeLessThan(48);
    const supply = median(d.get("supply_dew_point") ?? []);
    expect(supply).toBeLessThan(-54);
    expect(supply).toBeGreaterThan(-63);
    // 0.755 kW/K regeneration airflow and 75 % of the 90 kW heater
    const regen = median(d.get("regen_air_temperature") ?? []);
    expect(regen).toBeGreaterThan(100);
    expect(regen).toBeLessThan(122);
    const heater = median(d.get("regen_heater_power_kw") ?? []);
    expect(heater).toBeGreaterThan(58);
    expect(heater).toBeLessThan(80);
    expect(Math.abs(median(d.get("supply_airflow") ?? []) - 9000)).toBeLessThan(150);
    expect(Math.abs(median(d.get("air_changes_per_hour") ?? []) - 30)).toBeLessThan(0.6);
    expect(Math.abs(median(d.get("room_pressure") ?? []) - 25)).toBeLessThan(1.5);
    expect(Math.abs(median(d.get("room_temperature") ?? []) - 21)).toBeLessThan(0.5);
    expect(Math.abs(median(d.get("wheel_rpm") ?? []) - 0.25)).toBeLessThan(0.01);
    const power = median(d.get("power_draw") ?? []);
    expect(power).toBeGreaterThan(70);
    expect(power).toBeLessThan(95);
    expect((d.get("dew_point_alarm") ?? []).filter((v) => v === 1)).toHaveLength(0);
    expect(s.triggered).toEqual([]);
  });

  test("target_dew_point_c sets the room: -40 degC reads 127 ppm with a cooler regeneration", async () => {
    const wet = await createStack(SEED, 10, { target_dew_point_c: -40 });
    run(wet, 4 * HOUR);
    const d = collect(
      wet,
      ["room_dew_point", "room_moisture_ppm", "regen_air_temperature"],
      3 * HOUR,
    );
    expect(Math.abs(median(d.get("room_dew_point") ?? []) - -40)).toBeLessThan(2);
    expect(median(d.get("room_moisture_ppm") ?? [])).toBeGreaterThan(90);
    expect(median(d.get("room_moisture_ppm") ?? [])).toBeLessThan(160);
    const dry = await createStack(SEED, 10);
    run(dry, 4 * HOUR);
    const base = collect(dry, ["regen_air_temperature"], 3 * HOUR);
    expect(median(base.get("regen_air_temperature") ?? [])).toBeGreaterThan(
      median(d.get("regen_air_temperature") ?? []) + 8,
    );
  });

  test("a deep -55 degC target needs a lighter load and more air, and then holds", async () => {
    const s = await createStack(SEED, 10, {
      target_dew_point_c: -55,
      design_occupants: 2,
      design_airflow_m3h: 12000,
      regen_heater_kw: 120,
    });
    run(s, 3 * HOUR);
    const d = collect(
      s,
      ["room_dew_point", "room_moisture_ppm", "regen_air_temperature"],
      3 * HOUR,
    );
    expect(Math.abs(median(d.get("room_dew_point") ?? []) - -55)).toBeLessThan(1.5);
    // 20.7 ppm at -55 degC
    expect(median(d.get("room_moisture_ppm") ?? [])).toBeLessThan(28);
    expect(median(d.get("regen_air_temperature") ?? [])).toBeGreaterThan(115);
  });
});

describe("Dry room: people, airlock doors and make-up air", () => {
  test("each airlock opening injects a moisture burst that the airflow flushes within minutes", async () => {
    const s = await createStack(SEED, 1);
    run(s, 2 * 3600);
    const bursts: number[] = [];
    let armed = true;
    let sinceOpen = 0;
    let before = 0;
    let peak = 0;
    let rearmed = false;
    let opens = 0;
    for (let i = 0; i < 5 * 3600; i++) {
      s.scheduler.tick();
      const open = val(s, "door_open") === 1;
      if (open && armed) {
        armed = false;
        rearmed = false;
        sinceOpen = 0;
        opens++;
        before = val(s, "room_moisture_ppm");
        peak = before;
      } else if (open && sinceOpen > 60) {
        rearmed = true;
      }
      if (!armed) {
        sinceOpen++;
        peak = Math.max(peak, val(s, "room_moisture_ppm"));
        if (sinceOpen === 600) {
          if (!rearmed) {
            bursts.push(peak - before);
            expect(Math.abs(val(s, "room_moisture_ppm") - before)).toBeLessThan(15);
          }
          armed = true;
        }
      }
    }
    expect(opens).toBeGreaterThan(4);
    expect(bursts.length).toBeGreaterThan(3);
    // A 20 s personnel entry lets in about 11 g (+45 ppm); a 45 s material transfer twice that
    expect(median(bursts)).toBeGreaterThan(25);
    expect(median(bursts)).toBeLessThan(110);
    expect(Math.max(...bursts)).toBeLessThan(250);
  });

  test("the airlock is quiet while the room is unstaffed overnight and the staffed share is realistic", async () => {
    const s = await createStack(SEED, 60);
    const d = collect(s, ["people_in_room", "door_open", "room_dew_point"], 1440);
    const people = d.get("people_in_room") ?? [];
    const doors = d.get("door_open") ?? [];
    expect(Math.max(...people)).toBeGreaterThan(2.5);
    expect(Math.max(...people)).toBeLessThanOrEqual(3.2);
    expect(people.slice(1330, 1430).every((p) => p < 0.5)).toBe(true);
    expect(doors.slice(1330, 1430).filter((v) => v === 1)).toHaveLength(0);
    const staffed = doors.slice(0, 1320);
    expect(staffed.filter((v) => v === 1).length).toBeGreaterThan(0);
    expect(staffed.filter((v) => v === 1).length / staffed.length).toBeLessThan(0.1);
  });

  test("occupancy_pu = 0 removes the people load and the door cycles", async () => {
    const s = await createStack(SEED, 10);
    setSite(s, "staffing", 0);
    run(s, 2 * HOUR);
    const d = collect(s, ["people_moisture_kg_h", "door_open", "room_dew_point"], 3 * HOUR);
    expect(Math.max(...(d.get("people_moisture_kg_h") ?? []))).toBe(0);
    expect((d.get("door_open") ?? []).filter((v) => v === 1)).toHaveLength(0);
    expect(Math.abs(median(d.get("room_dew_point") ?? []) - -50)).toBeLessThan(1.5);
    expect(Math.max(...(d.get("room_dew_point") ?? []))).toBeLessThan(-45);
  });

  test("a wetter make-up air dew point is met with a hotter regeneration", async () => {
    const mild = await createStack(SEED, 10);
    run(mild, 3 * HOUR);
    const base = collect(mild, ["regen_air_temperature", "makeup_moisture_ppm"], 2 * HOUR);

    const humid = await createStack(SEED, 10);
    setSite(humid, "outdoor_dew", 20);
    run(humid, 3 * HOUR);
    const wet = collect(
      humid,
      ["regen_air_temperature", "makeup_moisture_ppm", "room_dew_point"],
      2 * HOUR,
    );

    // 12100 ppm at 10 degC, 23000 ppm at 20 degC
    expect(median(base.get("makeup_moisture_ppm") ?? [])).toBeGreaterThan(11000);
    expect(median(wet.get("makeup_moisture_ppm") ?? [])).toBeGreaterThan(21000);
    expect(median(wet.get("regen_air_temperature") ?? [])).toBeGreaterThan(
      median(base.get("regen_air_temperature") ?? []) + 6,
    );
    expect(Math.abs(median(wet.get("room_dew_point") ?? []) - -50)).toBeLessThan(3);
  });

  test("lost chilled water warms the room 4 K and takes about 30 % off the wheel", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const tempBefore = val(s, "room_temperature");
    const conditionBefore = val(s, "wheel_condition_pu");
    setSite(s, "chilled_water", 0);
    run(s, 1.5 * HOUR);
    expect(val(s, "room_temperature") - tempBefore).toBeGreaterThan(3);
    expect(val(s, "room_temperature") - tempBefore).toBeLessThan(5);
    expect(val(s, "cooling_load_kw")).toBe(0);
    expect(val(s, "wheel_condition_pu")).toBeLessThan(conditionBefore * 0.92);
  });
});

describe("Dry room: stopped", () => {
  test("stopped, the room loses its pressure and its dew point rises toward the make-up air", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 1 * HOUR);
    expect(Math.abs(val(s, "room_pressure"))).toBeLessThan(0.6);
    expect(val(s, "supply_airflow")).toBeLessThan(10);
    expect(val(s, "regen_heater_power_kw")).toBeLessThan(0.5);
    expect(val(s, "room_dew_point")).toBeGreaterThan(-30);
    expect(val(s, "power_draw")).toBeLessThan(1);
    expect(s.graph.getNode(s.id)?.members.get("availability_state")?.value).toBe("stopped");
  });
});

describe("Dry room: fault signatures", () => {
  test("wheel_stall: the rotor stops and the dew point climbs by tens of kelvin within 10 min", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const before = dewMedian(s, 60);
    trigger(s, "wheel_stall");
    run(s, 0.1 * HOUR);
    expect(val(s, "wheel_rpm")).toBeLessThan(0.02);
    const d = collect(s, ["room_dew_point", "supply_dew_point", "dew_point_alarm"], 0.12 * HOUR);
    // 10 to 17 min after the break
    expect(median(d.get("room_dew_point") ?? []) - before).toBeGreaterThan(20);
    expect(median(d.get("supply_dew_point") ?? [])).toBeGreaterThan(-25);
    expect((d.get("dew_point_alarm") ?? []).some((v) => v === 1)).toBe(true);
    expect(val(s, "regen_air_temperature")).toBeGreaterThan(100);

    run(s, 2.5 * HOUR);
    expect(Math.abs(dewMedian(s, 60) - -50)).toBeLessThan(4.5);
    expect(val(s, "wheel_rpm")).toBeGreaterThan(0.2);
  });

  test("regen_heater_failure: the regeneration air cools, the wheel saturates and the dew point creeps up", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const before = dewMedian(s, 60);
    trigger(s, "regen_heater_failure");
    run(s, 0.1 * HOUR);
    expect(val(s, "regen_heater_power_kw")).toBeLessThan(1);
    expect(val(s, "regen_air_temperature")).toBeLessThan(60);
    expect(val(s, "room_dew_point") - before).toBeLessThan(10);
    run(s, 0.2 * HOUR);
    const at18 = dewMedian(s, 20);
    run(s, 0.2 * HOUR);
    const at30 = dewMedian(s, 20);
    expect(at18 - before).toBeGreaterThan(8);
    expect(at30 - at18).toBeGreaterThan(8);
    expect(val(s, "wheel_media_dryness_pu")).toBeLessThan(0.2);
    expect(val(s, "dew_point_alarm")).toBe(1);
    expect(val(s, "wheel_rpm")).toBeGreaterThan(0.2);

    run(s, 2 * HOUR);
    expect(Math.abs(dewMedian(s, 60) - -50)).toBeLessThan(3.5);
  });

  test("airlock_breach: a held door floods the room, the pressure drops, and it dries back within an hour", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const before = dewMedian(s, 60);
    const pressureBefore = val(s, "room_pressure");
    trigger(s, "airlock_breach");
    const d = collect(
      s,
      ["room_dew_point", "room_pressure", "door_open", "dew_point_alarm"],
      0.1 * HOUR,
    );
    expect(Math.max(...(d.get("room_dew_point") ?? [])) - before).toBeGreaterThan(15);
    // 70 % of the pressure is vented through an open door
    expect(Math.min(...(d.get("room_pressure") ?? []))).toBeLessThan(pressureBefore * 0.4);
    expect((d.get("door_open") ?? []).filter((v) => v === 1).length).toBeGreaterThan(30);
    expect((d.get("dew_point_alarm") ?? []).some((v) => v === 1)).toBe(true);

    run(s, 1 * HOUR);
    expect(Math.abs(dewMedian(s, 60) - -50)).toBeLessThan(3);
    expect(val(s, "room_pressure")).toBeGreaterThan(22);
  });

  test("filter_loading: filter dp rises, airflow and pressure fall, and more moisture leaks in", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const before = collect(
      s,
      ["filter_dp", "supply_airflow", "room_pressure", "leakage_moisture_kg_h"],
      60,
    );
    trigger(s, "filter_loading");
    run(s, 0.6 * HOUR);
    const during = collect(
      s,
      ["filter_dp", "supply_airflow", "room_pressure", "leakage_moisture_kg_h"],
      60,
    );

    expect(median(during.get("filter_dp") ?? [])).toBeGreaterThan(
      median(before.get("filter_dp") ?? []) * 1.5,
    );
    expect(median(during.get("supply_airflow") ?? [])).toBeCloseTo(9000 * 0.85, -2);
    // 4x amplification: a 15 % airflow loss removes about 60 % of the pressure
    expect(median(during.get("room_pressure") ?? [])).toBeLessThan(13);
    expect(median(during.get("leakage_moisture_kg_h") ?? [])).toBeGreaterThan(
      median(before.get("leakage_moisture_kg_h") ?? []) * 2,
    );
  });
});
