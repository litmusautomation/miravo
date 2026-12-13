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
 * Physical realism validation for the purified-water-system model.
 *
 * Loads the built-in purified water system through the engine pipeline with a stub consumer that
 * supplies the kettle and cleaning draw through its input port. Asserts the loop hydraulics (velocity
 * from flow over the pipe area), the storage mass balance, the weekly 80 degC sanitization, the USP
 * limits on conductivity (1.3 uS/cm at 25 degC) and TOC (500 ppb), and the three faults.
 *
 * Run: bun test tests/validation/physical/purified-water-system-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/purified-water-system.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;
const HOUR = 3600;
const PIPE_AREA_M2 = 0.00196;

const CONSUMER = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "consumer" },
  members: {
    draw: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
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
  readonly timeMultiplier?: number;
}

async function createStack(options: StackOptions = {}): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: options.timeMultiplier ?? 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(CONSUMER);
  runtime.spawn("consumer", 1, { assetName: "consumer-001" });
  runtime.spawn("purified-water-system", 1, {
    assetName: "pw-001",
    parameterOverrides: options.parameterOverrides ?? {},
    inputBindings: { draw_lpm: { asset: "consumer-001", member: "draw" } },
  });
  return { graph, runtime, scheduler, faultEngine, bus, model, id: "pw-001" };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function setDraw(s: Stack, lpm: number): void {
  s.runtime.setMemberValue("consumer-001", "draw", lpm);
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

describe("Purified water: loop and storage at boot", () => {
  test("boots live: the loop runs at 12 m3/h and 1.7 m/s, at 22 degC, with permeate in specification", async () => {
    const s = await createStack();
    run(s, 300);
    const velocity = collect(s, "loop_velocity_ms", 600);
    expect(mean(velocity)).toBeGreaterThan(1.65);
    expect(mean(velocity)).toBeLessThan(1.75);
    expect(Math.min(...velocity)).toBeGreaterThan(1);
    expect(mean(collect(s, "loop_temperature_c", 600))).toBeGreaterThan(21.5);
    expect(mean(collect(s, "loop_temperature_c", 600))).toBeLessThan(22.5);
    const conductivity = collect(s, "conductivity_uscm", 600);
    expect(Math.max(...conductivity)).toBeLessThan(1.3);
    expect(mean(conductivity)).toBeGreaterThan(0.4);
    expect(mean(collect(s, "toc_ppb", 600))).toBeLessThan(500);
    expect(val(s, "loop_pump_running")).toBe(1);
    expect(val(s, "running")).toBe(1);
  });

  test("loop velocity is flow over the pipe's free area", async () => {
    const s = await createStack({ parameterOverrides: { loop_design_flow_m3h: 6 } });
    run(s, 60);
    const expected = 6 / 3600 / PIPE_AREA_M2;
    expect(mean(collect(s, "loop_velocity_ms", 120))).toBeGreaterThan(expected * 0.99);
    expect(mean(collect(s, "loop_velocity_ms", 120))).toBeLessThan(expected * 1.01);
  });
});

describe("Purified water: storage mass balance", () => {
  test("the RO refills the tank for every litre the loop draws, within 3 %", async () => {
    const s = await createStack();
    setDraw(s, 20);
    run(s, 600);
    const startLevel = val(s, "tank_level_pct");
    let roLitres = 0;
    let drawLitres = 0;
    const levels: number[] = [];
    for (let i = 0; i < 6 * HOUR; i++) {
      s.scheduler.tick();
      roLitres += val(s, "ro_production_lpm") / 60;
      drawLitres += val(s, "delivered_draw_lpm") / 60;
      levels.push(val(s, "tank_level_pct"));
    }
    const endLevel = levels[levels.length - 1] ?? startLevel;
    const storedLitres = ((endLevel - startLevel) / 100) * 3000;
    const balance = roLitres - drawLitres - storedLitres;
    expect(Math.abs(balance)).toBeLessThan(0.03 * drawLitres);
    expect(Math.min(...levels)).toBeGreaterThan(35);
    expect(Math.max(...levels)).toBeLessThan(95);
    expect(roLitres).toBeGreaterThan(0);
    expect(drawLitres).toBeGreaterThan(20 * 60 * 5);
  });

  test("the RO runs only between the low and high level set-points", async () => {
    const s = await createStack();
    setDraw(s, 0);
    run(s, 60);
    // Level 75 % sits between the 40 % and 90 % set-points: the RO is off and the tank holds.
    // The flow meter's noise is about ±0.2 L/min around zero.
    expect(mean(collect(s, "ro_production_lpm", 120))).toBeLessThan(0.3);
  });
});

describe("Purified water: weekly sanitization", () => {
  test("80 degC hot water for an hour at hour 72 of each week, then back to 22 degC", async () => {
    // One-minute ticks: 72 h is tick 4320 and the hour ends at tick 4380.
    const s = await createStack({ timeMultiplier: 60 });
    const active: number[] = [];
    let peak = 0;
    for (let tick = 1; tick <= 4500; tick++) {
      s.scheduler.tick();
      if (val(s, "sanitize_active") === 1) {
        active.push(tick);
        peak = Math.max(peak, val(s, "loop_temperature_c"));
      }
    }
    expect(active[0]).toBeGreaterThan(4315);
    expect(active[0]).toBeLessThan(4325);
    expect(active.length).toBeGreaterThan(58);
    expect(active.length).toBeLessThan(62);
    expect(peak).toBeGreaterThan(75);
    expect(peak).toBeLessThan(81);
    expect(val(s, "loop_temperature_c")).toBeLessThan(35);
  });
});

describe("Purified water: UV lamp and water quality", () => {
  test("UV intensity falls to 65 % at the rated 1000 h life", async () => {
    // One tick is 1000 simulated seconds: 3600 ticks is 1000 operating hours.
    const s = await createStack({ timeMultiplier: 1000, parameterOverrides: { uv_life_h: 1000 } });
    run(s, 3600);
    expect(val(s, "uv_hours")).toBeGreaterThan(999);
    expect(val(s, "uv_intensity_pct")).toBeGreaterThan(64);
    expect(val(s, "uv_intensity_pct")).toBeLessThan(66);
  });

  test("a weak UV lamp lets TOC rise above 180 ppb within half an hour, and it recovers", async () => {
    const s = await createStack();
    run(s, 300);
    trigger(s, "uv_lamp_aging");
    run(s, 1800);
    expect(val(s, "toc_ppb")).toBeGreaterThan(180);
    run(s, 7200);
    expect(val(s, "toc_ppb")).toBeLessThan(140);
  });

  test("RO membrane fouling creeps conductivity past the 1.3 uS/cm limit and stays until reset", async () => {
    const s = await createStack();
    run(s, 300);
    trigger(s, "ro_membrane_fouling");
    run(s, 1800);
    expect(val(s, "conductivity_uscm")).toBeGreaterThan(0.9);
    expect(val(s, "conductivity_uscm")).toBeLessThan(1.2);
    run(s, 2400);
    expect(val(s, "conductivity_uscm")).toBeGreaterThan(1.3);
    run(s, 3600);
    expect(val(s, "conductivity_uscm")).toBeGreaterThan(1.3);
  });
});

describe("Purified water: loop pump", () => {
  test("a bearing fault runs the pump bearing 25 K hot and cuts the loop flow by 10 %", async () => {
    const s = await createStack();
    run(s, 300);
    const baseFlow = mean(collect(s, "loop_flow_m3h", 60));
    trigger(s, "loop_pump_bearing_fault");
    run(s, 1200);
    expect(val(s, "pump_bearing_temp_c")).toBeGreaterThan(60);
    expect(val(s, "loop_flow_m3h")).toBeLessThan(baseFlow * 0.95);
    expect(val(s, "loop_flow_m3h")).toBeGreaterThan(baseFlow * 0.85);
  });
});

describe("Purified water system: the loop delivers the draws", () => {
  test("a stopped system delivers nothing and its tank holds", async () => {
    const s = await createStack();
    setDraw(s, 80);
    run(s, 120);
    expect(val(s, "delivered_draw_lpm")).toBeGreaterThan(75);
    s.runtime.setMemberValue(s.id, "run_command", false);
    run(s, 60);
    expect(val(s, "loop_flow_m3h")).toBeLessThan(1.5);
    expect(val(s, "delivered_draw_lpm")).toBe(0);
    const level = val(s, "tank_level_pct");
    run(s, 600);
    expect(val(s, "delivered_draw_lpm")).toBe(0);
    expect(val(s, "tank_level_pct")).toBeGreaterThan(level - 0.25);
  });

  test("a seized loop pump delivers nothing while the tank keeps its water", async () => {
    const s = await createStack();
    setDraw(s, 80);
    run(s, 120);
    trigger(s, "loop_pump_seizure");
    run(s, 120);
    expect(val(s, "loop_flow_m3h")).toBeLessThan(1.5);
    expect(val(s, "delivered_draw_lpm")).toBe(0);
  });

  test("the loop can deliver no more than it flows: a 0.6 m3/h loop caps an 80 L/min draw at 10 L/min", async () => {
    const s = await createStack({ parameterOverrides: { loop_design_flow_m3h: 0.6 } });
    setDraw(s, 80);
    run(s, 120);
    expect(val(s, "delivered_draw_lpm")).toBeGreaterThan(9.5);
    expect(val(s, "delivered_draw_lpm")).toBeLessThan(10.1);
  });

  test("a 50,000 L/h RO refills the tank at 833 L/min, not the old 100 L/min cap", async () => {
    const s = await createStack({
      parameterOverrides: { ro_capacity_lph: 50000, tank_volume_l: 100 },
    });
    setDraw(s, 80);
    const production = collect(s, "ro_production_lpm", 300);
    expect(Math.max(...production)).toBeGreaterThan(820);
    expect(Math.max(...production)).toBeLessThan(850);
  });
});
