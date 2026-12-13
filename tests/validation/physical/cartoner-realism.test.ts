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
 * Physical realism validation for the cartoner model.
 *
 * Loads the built-in model through the full engine pipeline and asserts boot-live values
 * (12 pouches a carton, 335 pouches a minute), stop behaviour, blank magazine drain, the glue
 * temperature fault and its closure rejects, and the vacuum loss precursor.
 *
 * Run: bun test tests/validation/physical/cartoner-realism.test.ts
 */

const MODEL_PATH = resolve(import.meta.dir, "../../../packages/content/models/cartoner.asset.yaml");

const SEED = 42;
const TICK_MS = 1000;

interface SimStack {
  bus: ReturnType<typeof createEventBus>;
  graph: AssetGraph;
  runtime: AssetRuntime;
  scheduler: Scheduler;
  faultEngine: FaultEngine;
}

async function createCartonerStack(seed = SEED): Promise<SimStack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const rng = createSeededRNG(seed);
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, rng, lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn("cartoner", 1);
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

function getBool(graph: AssetGraph, id: string, member: string): boolean {
  const v = graph.getNode(id)?.members.get(member)?.value;
  if (typeof v !== "boolean") throw new Error(`${member} not boolean: ${v}`);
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

function getNode(graph: AssetGraph, id: string) {
  const node = graph.getNode(id);
  if (!node) throw new Error(`Node ${id} not found`);
  return node;
}

function getFault(runtime: AssetRuntime, name: string) {
  const model = runtime.getModel("cartoner");
  const fault = model?.faults?.find((f) => f.name === name);
  if (!fault) throw new Error(`Fault ${name} not found`);
  return fault;
}

describe("Cartoner: boot live", () => {
  test("packs 12 pouches per carton at about 27.9 cartons a minute", async () => {
    const { graph, scheduler } = await createCartonerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    const cartons = collect(scheduler, graph, id, "cartons_per_min", 60);
    const pouches = collect(scheduler, graph, id, "pouches_packed_per_min", 60);
    expect(median(cartons)).toBeGreaterThan(27.4);
    expect(median(cartons)).toBeLessThan(28.4);
    expect(median(pouches)).toBeGreaterThan(330);
    expect(median(pouches)).toBeLessThan(340);
    expect(getBool(graph, id, "running")).toBe(true);
  });

  test("carton weight, glue, vacuum and magazine sit at healthy values", async () => {
    const { graph, scheduler } = await createCartonerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);
    // Magazine boots at 62 % used, so 38 % of blanks remain, less about 1.5 % after 30 s.
    const level = getVal(graph, id, "blank_magazine_level_pct");
    expect(level).toBeGreaterThan(35);
    expect(level).toBeLessThan(38);

    // 12 x (140 cm2 patch: 312 g/m2 coat less 10 % dried off plus 150 g/m2 films, and its foil pouch) plus
    // 12.6 g of board is 123.5 g.
    const weight = median(collect(scheduler, graph, id, "carton_weight_g", 60));
    expect(weight).toBeGreaterThan(122.5);
    expect(weight).toBeLessThan(124.5);
    expect(median(collect(scheduler, graph, id, "glue_temp_degc", 30))).toBeGreaterThan(178);
    expect(median(collect(scheduler, graph, id, "glue_temp_degc", 30))).toBeLessThan(182);
    expect(median(collect(scheduler, graph, id, "blank_pick_vacuum_kpa", 30))).toBeGreaterThan(49);
    expect(median(collect(scheduler, graph, id, "blank_pick_vacuum_kpa", 30))).toBeLessThan(55);
  });
});

describe("Cartoner: blank magazine", () => {
  test("magazine drains about 3.1 % a minute at 27.9 cartons a minute", async () => {
    const { graph, scheduler } = await createCartonerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    const start = getVal(graph, id, "blank_magazine_level_pct");
    runTicks(scheduler, 60);
    const drop = start - getVal(graph, id, "blank_magazine_level_pct");

    // 900 blanks last about 32 minutes: 100 % / 32.2 min is about 3.1 % a minute.
    expect(drop).toBeGreaterThan(2.8);
    expect(drop).toBeLessThan(3.4);
  });
});

describe("Cartoner: stopped state", () => {
  test("cartons, weight, rejects and vacuum read zero when stopped; glue stays hot and magazine holds", async () => {
    const { graph, runtime, scheduler } = await createCartonerStack();
    const id = getAssetId(graph);
    runtime.setMemberValue(id, "run_command", false);
    runTicks(scheduler, 60);
    const levelStopped = getVal(graph, id, "blank_magazine_level_pct");

    expect(getVal(graph, id, "cartons_per_min")).toBe(0);
    expect(getVal(graph, id, "pouches_packed_per_min")).toBe(0);
    expect(getVal(graph, id, "carton_weight_g")).toBe(0);
    expect(getVal(graph, id, "closure_reject_pct")).toBe(0);
    expect(getVal(graph, id, "blank_pick_vacuum_kpa")).toBe(0);
    expect(getBool(graph, id, "running")).toBe(false);

    runTicks(scheduler, 240);
    expect(getVal(graph, id, "blank_magazine_level_pct")).toBeCloseTo(levelStopped, 1);
    expect(getVal(graph, id, "glue_temp_degc")).toBeGreaterThan(175);
  });
});

describe("Cartoner: glue temperature low", () => {
  test("glue runs 25 degC cold and closure rejects rise above 6 %", async () => {
    const { bus, graph, scheduler, faultEngine, runtime } = await createCartonerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);
    expect(median(collect(scheduler, graph, id, "closure_reject_pct", 30))).toBeLessThan(0.6);

    faultEngine.triggerFault(getNode(graph, id), getFault(runtime, "glue_temp_low"), bus);
    runTicks(scheduler, 180);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    const glue = median(collect(scheduler, graph, id, "glue_temp_degc", 30));
    expect(glue).toBeGreaterThan(150);
    expect(glue).toBeLessThan(160);
    // 0.2 % + 0.3 % x 25 degC is about 7.7 % closure rejects.
    const rejects = median(collect(scheduler, graph, id, "closure_reject_pct", 30));
    expect(rejects).toBeGreaterThan(6);
    expect(rejects).toBeLessThan(9);
  });
});

describe("Cartoner: vacuum loss", () => {
  test("vacuum sags to 0.8x over the five-minute precursor, then the loss stops the cartoner", async () => {
    const { bus, graph, scheduler, faultEngine, runtime } = await createCartonerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    faultEngine.triggerFault(getNode(graph, id), getFault(runtime, "vacuum_loss"), bus, true);
    // Late in the precursor (about 0.82x): 52 kPa has sagged to about 42 kPa, before the loss activates at 300 s.
    runTicks(scheduler, 250);
    const vacuumPrecursor = median(collect(scheduler, graph, id, "blank_pick_vacuum_kpa", 20));
    expect(vacuumPrecursor).toBeGreaterThan(38);
    expect(vacuumPrecursor).toBeLessThan(44);

    runTicks(scheduler, 60);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    expect(getVal(graph, id, "cartons_per_min")).toBe(0);
    expect(getVal(graph, id, "blank_pick_vacuum_kpa")).toBeLessThan(20);
  });
});

describe("Cartoner: end of life", () => {
  test("cam drive failure is gated on critical and stops the cartoner with no duration", async () => {
    const { runtime } = await createCartonerStack();
    const fault = getFault(runtime, "cam_drive_failure");
    expect(fault.trigger.lifecycle_stage).toBe("critical");
    expect(fault.production_effect).toBe("stop");
    expect(fault.effects.cartons_per_min).not.toHaveProperty("duration_s");
  });
});
