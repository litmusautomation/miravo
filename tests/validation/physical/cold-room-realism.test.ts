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

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/cold-room.asset.yaml",
);
const SEED = 4;
const TICK_MS = 1000;
const SETPOINT = -20;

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
  timeMultiplier = 1,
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
      model: { name: "plant" },
      members: {
        coverage: { kind: "variable", data_type: "Double", access: "readwrite", default: 1 },
        dock_temp: { kind: "variable", data_type: "Double", access: "readwrite", default: 20 },
        inbound_kw: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
      },
    }),
  );
  runtime.spawn("plant", 1, { assetName: "plant-001" });
  runtime.spawn("cold-room", 1, {
    assetName: "room-001",
    parameterOverrides,
    inputBindings: {
      refrigeration_available: { asset: "plant-001", member: "coverage" },
      ambient_temp: { asset: "plant-001", member: "dock_temp" },
      product_load_kw: { asset: "plant-001", member: "inbound_kw" },
    },
  });
  const triggered: string[] = [];
  bus.on("fault:triggered", (evt) => triggered.push(evt.fault));
  return {
    bus,
    graph,
    runtime,
    scheduler,
    faultEngine,
    lifecycleEngine,
    id: "room-001",
    triggered,
  };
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

function std(a: readonly number[]): number {
  const mean = a.reduce((sum, v) => sum + v, 0) / a.length;
  return Math.sqrt(a.reduce((sum, v) => sum + (v - mean) ** 2, 0) / a.length);
}

function slopePerHour(a: readonly number[]): number {
  const n = a.length;
  const meanX = (n - 1) / 2;
  const meanY = a.reduce((sum, v) => sum + v, 0) / n;
  let num = 0;
  let den = 0;
  a.forEach((y, x) => {
    num += (x - meanX) * (y - meanY);
    den += (x - meanX) ** 2;
  });
  return (num / den) * HOUR;
}

function trigger(s: Stack, faultName: string): void {
  const node = s.graph.getNode(s.id);
  const fault = s.runtime.getModel("cold-room")?.faults?.find((f) => f.name === faultName);
  if (!node || !fault) throw new Error(`Fault ${faultName} not found`);
  s.faultEngine.triggerFault(node, fault, s.bus);
}

function setPlant(s: Stack, member: string, value: number): void {
  s.runtime.setMemberValue("plant-001", member, value);
}

const HOUR = 3600 / 10;

describe("Cold room: steady state at setpoint", () => {
  test("room air holds the setpoint, the product follows, frost stays low before the first defrost", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    const d = collect(
      s,
      [
        "room_temperature",
        "product_temperature",
        "refrigeration_duty",
        "frost_level",
        "evaporator_coil_temperature",
        "relative_humidity",
        "power_draw",
        "cooling_load_kw",
      ],
      5 * HOUR,
    );

    const temp = d.get("room_temperature") ?? [];
    expect(Math.abs(median(temp) - SETPOINT)).toBeLessThan(0.3);
    expect(std(temp)).toBeLessThan(0.4);
    expect(Math.min(...temp)).toBeGreaterThan(SETPOINT - 1.2);
    expect(Math.max(...temp)).toBeLessThan(SETPOINT + 1.5);
    expect(Math.abs(median(d.get("product_temperature") ?? []) - SETPOINT)).toBeLessThan(0.5);

    // 20 kW of load against about 37 kW of capacity: the duty modulates around 55 %
    const duty = median(d.get("refrigeration_duty") ?? []);
    expect(duty).toBeGreaterThan(40);
    expect(duty).toBeLessThan(75);
    expect(median(d.get("cooling_load_kw") ?? [])).toBeGreaterThan(13);
    expect(median(d.get("cooling_load_kw") ?? [])).toBeLessThan(27);
    expect(Math.max(...(d.get("frost_level") ?? []))).toBeGreaterThan(0.2);
    expect(Math.max(...(d.get("frost_level") ?? []))).toBeLessThan(0.45);
    // Evaporator coil about 7 K below the air; freezer room humidity 80-92 %
    const coil = median(d.get("evaporator_coil_temperature") ?? []);
    expect(coil).toBeLessThan(SETPOINT - 5);
    expect(coil).toBeGreaterThan(SETPOINT - 14);
    const rh = median(d.get("relative_humidity") ?? []);
    expect(rh).toBeGreaterThan(80);
    expect(rh).toBeLessThan(92);
    const power = median(d.get("power_draw") ?? []);
    expect(power).toBeGreaterThan(6);
    expect(power).toBeLessThan(18);
    expect(s.triggered).toEqual([]);
  });

  test("a chilled room at +4 degC holds its setpoint with a lighter load", async () => {
    const s = await createStack(SEED, 10, {
      setpoint_c: 4,
      insulation_ua_kw_k: 0.15,
      refrigeration_capacity_kw: 25,
    });
    run(s, 2 * HOUR);
    const d = collect(s, ["room_temperature", "refrigeration_duty"], 3 * HOUR);
    expect(Math.abs(median(d.get("room_temperature") ?? []) - 4)).toBeLessThan(0.3);
    expect(Math.max(...(d.get("room_temperature") ?? []))).toBeLessThan(5.5);
    // 16 K delta and no frozen-stock coil load: far less duty than the freezer needs
    expect(median(d.get("refrigeration_duty") ?? [])).toBeLessThan(55);
  });

  test("a warm dock raises the load, the duty and the compressor power", async () => {
    const cool = await createStack(SEED, 10);
    run(cool, 2 * HOUR);
    const base = collect(cool, ["refrigeration_duty", "power_draw"], 2 * HOUR);

    const warm = await createStack(SEED, 10);
    setPlant(warm, "dock_temp", 32);
    run(warm, 2 * HOUR);
    const hot = collect(warm, ["refrigeration_duty", "power_draw", "room_temperature"], 2 * HOUR);

    // 52 K instead of 40 K across the envelope and doors: about 30 % more load
    expect(median(hot.get("refrigeration_duty") ?? [])).toBeGreaterThan(
      median(base.get("refrigeration_duty") ?? []) * 1.2,
    );
    expect(median(hot.get("power_draw") ?? [])).toBeGreaterThan(
      median(base.get("power_draw") ?? []) * 1.15,
    );
    expect(Math.abs(median(hot.get("room_temperature") ?? []) - SETPOINT)).toBeLessThan(0.5);
  });
});

describe("Cold room: dock door activity", () => {
  test("each opening pushes the room up a fraction of a kelvin and it recovers within minutes", async () => {
    const s = await createStack(SEED, 1);
    run(s, 3600);
    const peaks: number[] = [];
    let before = 0;
    let armed = true;
    let sinceOpen = 0;
    let peak = -99;
    let maxInfiltration = 0;
    for (let i = 0; i < 4 * 3600; i++) {
      s.scheduler.tick();
      const open = val(s, "door_open") === 1;
      if (open) maxInfiltration = Math.max(maxInfiltration, val(s, "infiltration_load_kw"));
      if (open && armed) {
        armed = false;
        sinceOpen = 0;
        peak = -99;
        before = val(s, "room_temperature");
      }
      if (!armed) {
        sinceOpen++;
        peak = Math.max(peak, val(s, "room_temperature"));
        if (sinceOpen === 600) {
          peaks.push(peak - before);
          armed = true;
        }
      }
    }
    expect(peaks.length).toBeGreaterThan(5);
    // 9 m2 x 40 K x 0.1 kW/(m2 K) while the door is open
    expect(maxInfiltration).toBeGreaterThan(30);
    expect(maxInfiltration).toBeLessThan(40);
    // A 90 s opening at 36 kW lifts the air 0.5-1 K; the largest overlapping openings stay under 2 K
    expect(median(peaks)).toBeGreaterThan(0.4);
    expect(median(peaks)).toBeLessThan(1.2);
    expect(Math.max(...peaks)).toBeLessThan(2);
    expect(Math.abs(val(s, "room_temperature") - SETPOINT)).toBeLessThan(1.5);
  });

  test("door_openings_per_hour sets the opening rate, the infiltration and the frost growth", async () => {
    const count = async (
      rate: number,
    ): Promise<{ perHour: number; infiltration: number; frost: number }> => {
      const s = await createStack(SEED, 10, { door_openings_per_hour: rate });
      run(s, 1 * HOUR);
      const start = val(s, "door_open_count");
      const d = collect(s, ["infiltration_load_kw", "frost_level"], 6 * HOUR);
      const inf = d.get("infiltration_load_kw") ?? [];
      return {
        perHour: (val(s, "door_open_count") - start) / 6,
        infiltration: inf.reduce((a, b) => a + b, 0) / inf.length,
        frost: Math.max(...(d.get("frost_level") ?? [])),
      };
    };
    const none = await count(0);
    const low = await count(3);
    const high = await count(12);
    expect(none.perHour).toBe(0);
    expect(none.infiltration).toBe(0);
    expect(low.perHour).toBeGreaterThan(1.5);
    expect(low.perHour).toBeLessThan(5);
    expect(high.perHour).toBeGreaterThan(8);
    expect(high.perHour).toBeLessThan(14);
    // 90 s per opening: the average infiltration is the open-time share of 36 kW
    expect(high.infiltration).toBeGreaterThan(low.infiltration * 2.5);
    expect(high.infiltration).toBeGreaterThan(4);
    expect(high.infiltration).toBeLessThan(20);
    expect(high.frost).toBeGreaterThan(none.frost);
  });

  test("door_open_minutes totals the open time", async () => {
    const s = await createStack(SEED, 10);
    run(s, 4 * HOUR);
    const opens = val(s, "door_open_count");
    const minutes = val(s, "door_open_minutes");
    expect(opens).toBeGreaterThan(12);
    expect(minutes / opens).toBeGreaterThan(1.2);
    expect(minutes / opens).toBeLessThan(1.7);
  });
});

describe("Cold room: defrost cycle", () => {
  test("frost builds, the defrost warms the room a few kelvin and clears the coil, then it pulls down", async () => {
    const s = await createStack(SEED, 10);
    run(s, 7 * HOUR);
    const frostBefore = val(s, "frost_level");
    expect(frostBefore).toBeGreaterThan(0.2);
    const capacityBefore = val(s, "available_capacity_kw");

    // 7 h to 9 h covers the defrost at 7.67 h to 8 h
    const d = collect(
      s,
      [
        "room_temperature",
        "defrost_tag",
        "frost_level",
        "evaporator_coil_temperature",
        "refrigeration_duty",
        "available_capacity_kw",
        "evaporator_fan_speed",
      ],
      2 * HOUR,
    );
    const tag = d.get("defrost_tag") ?? [];
    const temp = d.get("room_temperature") ?? [];
    const defrostTicks = tag.filter((v) => v > 0.5).length;
    expect(defrostTicks).toBeGreaterThan(110);
    expect(defrostTicks).toBeLessThan(130);

    const lastDefrost = tag.lastIndexOf(1);
    const peak = Math.max(...temp);
    // The element heat that leaks into the room lifts it 1.5-4.5 K
    expect(peak - SETPOINT).toBeGreaterThan(1.5);
    expect(peak - SETPOINT).toBeLessThan(4.5);
    const coilDuring = (d.get("evaporator_coil_temperature") ?? []).filter(
      (_, i) => (tag[i] ?? 0) > 0.5,
    );
    expect(Math.max(...coilDuring)).toBeGreaterThan(0);
    expect(
      Math.max(...(d.get("available_capacity_kw") ?? []).filter((_, i) => (tag[i] ?? 0) > 0.5)),
    ).toBeLessThan(1);
    expect(
      Math.max(...(d.get("evaporator_fan_speed") ?? []).filter((_, i) => (tag[i] ?? 0) > 0.5)),
    ).toBeLessThan(5);
    expect(val(s, "frost_level")).toBeLessThan(0.1);
    const afterHour = temp.slice(lastDefrost + 360);
    expect(Math.abs(median(afterHour) - SETPOINT)).toBeLessThan(0.5);
    const capacityAfter = (d.get("available_capacity_kw") ?? [])[lastDefrost + 60] ?? 0;
    expect(capacityAfter).toBeGreaterThan(capacityBefore);
    expect(
      Math.max(...(d.get("refrigeration_duty") ?? []).slice(lastDefrost + 1, lastDefrost + 30)),
    ).toBeGreaterThan(85);
  });

  test("defrost_offset_min moves the first defrost earlier", async () => {
    const s = await createStack(SEED, 10, { defrost_offset_min: 120 });
    run(s, 5 * HOUR);
    // 120 min offset: the defrost window opens at 340 min, so it has run by 5.7 h
    const d = collect(s, ["defrost_tag"], 1 * HOUR);
    expect((d.get("defrost_tag") ?? []).some((v) => v > 0.5)).toBe(true);
  });
});

describe("Cold room: loss of refrigeration", () => {
  test("the room warms at the pace of its thermal mass when the plant drops out, the product lags, and it recovers", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    setPlant(s, "coverage", 0);
    run(s, 0.4 * HOUR);
    const first = median(
      collect(s, ["room_temperature"], 0.2 * HOUR).get("room_temperature") ?? [],
    );
    run(s, 0.4 * HOUR);
    const d = collect(s, ["room_temperature", "product_temperature"], 4 * HOUR);
    const air = d.get("room_temperature") ?? [];

    // The air first jumps 1.5-3.5 K above the product (about 10 min), then follows the stock
    expect(first - SETPOINT).toBeGreaterThan(1.5);
    expect(first - SETPOINT).toBeLessThan(3.5);
    // 13 to 19 kW of gain into the 120 000 kJ/K of stock and air: 0.3-0.9 K/h
    expect(slopePerHour(air)).toBeGreaterThan(0.3);
    expect(slopePerHour(air)).toBeLessThan(0.9);
    const product = d.get("product_temperature") ?? [];
    expect(slopePerHour(product)).toBeGreaterThan(0.2);
    expect(median(air.slice(-60)) - median(product.slice(-60))).toBeGreaterThan(1.5);
    expect(median(product.slice(-60))).toBeGreaterThan(SETPOINT);
    expect(val(s, "refrigeration_duty")).toBeGreaterThan(95);
    expect(val(s, "available_capacity_kw")).toBe(0);
    expect(val(s, "temperature_alarm")).toBe(1);
    expect(val(s, "excursion_count")).toBe(1);
    expect(s.triggered).toEqual([]);

    setPlant(s, "coverage", 1);
    run(s, 5 * HOUR);
    expect(Math.abs(val(s, "room_temperature") - SETPOINT)).toBeLessThan(1);
    expect(val(s, "temperature_alarm")).toBe(0);
  });

  test("a stopped room warms toward the dock with no refrigeration power", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 6 * HOUR);
    // 13 kW of envelope and fan-free gain into the stock: about 0.35 K/h
    expect(val(s, "room_temperature")).toBeGreaterThan(SETPOINT + 3);
    expect(val(s, "room_temperature")).toBeLessThan(SETPOINT + 10);
    expect(val(s, "available_capacity_kw")).toBe(0);
    expect(val(s, "evaporator_fan_speed")).toBe(0);
    expect(val(s, "power_draw")).toBeLessThan(0.5);
    expect(s.graph.getNode(s.id)?.members.get("availability_state")?.value).toBe("stopped");
  });

  test("warm product put in warms the stock slowly, raises the duty, and the air stays on setpoint", async () => {
    const base = await createStack(SEED, 10);
    run(base, 2 * HOUR);
    const baseDuty = median(
      collect(base, ["refrigeration_duty"], 1 * HOUR).get("refrigeration_duty") ?? [],
    );

    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    setPlant(s, "inbound_kw", 12);
    run(s, 5 * HOUR);
    const d = collect(
      s,
      ["room_temperature", "product_temperature", "refrigeration_duty"],
      1 * HOUR,
    );
    // 12 kW into the stock settles at 1.5 K above the air with a 4 h time constant; the air is regulated
    expect(median(d.get("product_temperature") ?? [])).toBeGreaterThan(SETPOINT + 0.7);
    expect(median(d.get("product_temperature") ?? [])).toBeLessThan(SETPOINT + 2.5);
    expect(median(d.get("refrigeration_duty") ?? [])).toBeGreaterThan(baseDuty + 15);
    expect(Math.abs(median(d.get("room_temperature") ?? []) - SETPOINT)).toBeLessThan(0.5);
  });
});

describe("Cold room: fault signatures", () => {
  test("door_left_open: infiltration triples and the room climbs past the alarm band", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    trigger(s, "door_left_open");
    const d = collect(
      s,
      ["room_temperature", "infiltration_load_kw", "temperature_alarm", "door_open"],
      1 * HOUR,
    );
    expect(Math.max(...(d.get("infiltration_load_kw") ?? []))).toBeGreaterThan(80);
    expect(Math.max(...(d.get("room_temperature") ?? [])) - SETPOINT).toBeGreaterThan(4);
    const alarm = d.get("temperature_alarm") ?? [];
    expect(alarm.some((v) => v === 1)).toBe(true);
    expect(alarm.indexOf(1)).toBeGreaterThan(120);
    run(s, 4 * HOUR);
    expect(Math.abs(val(s, "room_temperature") - SETPOINT)).toBeLessThan(1);
    expect(val(s, "temperature_alarm")).toBe(0);
  });

  test("defrost_failure: frost keeps building through the missed defrosts and the capacity falls", async () => {
    const healthy = await createStack(SEED, 10);
    run(healthy, 14 * HOUR);
    const healthyFrost = val(healthy, "frost_level");
    const healthyCapacity = val(healthy, "available_capacity_kw");

    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    trigger(s, "defrost_failure");
    const d = collect(
      s,
      ["frost_level", "available_capacity_kw", "refrigeration_duty", "defrost_tag"],
      12 * HOUR,
    );
    expect(Math.max(...(d.get("defrost_tag") ?? []))).toBeLessThan(0.1);
    const frost = d.get("frost_level") ?? [];
    expect(frost[frost.length - 1]).toBeGreaterThan(0.5);
    expect(frost[frost.length - 1]).toBeGreaterThan(healthyFrost * 2);
    const capacity = d.get("available_capacity_kw") ?? [];
    expect(capacity[capacity.length - 1]).toBeLessThan(30);
    expect(capacity[capacity.length - 1]).toBeLessThan(healthyCapacity - 4);
    const duty = d.get("refrigeration_duty") ?? [];
    expect(median(duty.slice(-120))).toBeGreaterThan(median(duty.slice(0, 120)) + 8);
  });

  test("evap_fan_failure: the fans stop, capacity falls to a fraction and the room warms", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    trigger(s, "evap_fan_failure");
    run(s, 0.1 * HOUR);
    expect(val(s, "evaporator_fan_speed")).toBeLessThan(5);
    expect(val(s, "available_capacity_kw")).toBeLessThan(10);
    run(s, 1.5 * HOUR);
    expect(val(s, "room_temperature") - SETPOINT).toBeGreaterThan(1.2);
    expect(val(s, "refrigeration_duty")).toBeGreaterThan(95);
  });

  test("refrigeration_loss: the internal fault zeroes the coverage although the input is 1", async () => {
    const s = await createStack(SEED, 10);
    run(s, 2 * HOUR);
    trigger(s, "refrigeration_loss");
    run(s, 0.2 * HOUR);
    expect(val(s, "refrigeration_available_pu")).toBeLessThan(0.01);
    expect(val(s, "available_capacity_kw")).toBeLessThan(0.5);
    run(s, 1.3 * HOUR);
    expect(val(s, "room_temperature") - SETPOINT).toBeGreaterThan(1.5);
    expect(s.graph.getNode(s.id)?.members.get("active_fault_code")?.value).toBe(
      "refrigeration_loss",
    );
  });
});
