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
 * Physical realism validation for the case-packer model.
 *
 * Loads the built-in model through the full engine pipeline and asserts boot-live values
 * (10 cartons a case, 2.79 cases a minute), stop behaviour, grip misses on low shop air, tape
 * consumption and tape-out, and the end-of-life erector fault.
 *
 * Run: bun test tests/validation/physical/case-packer-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/case-packer.asset.yaml",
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

/** `airBar` overrides the unbound supply_air_pressure port default (the shop header the template binds). */
async function createCasePackerStack(airBar?: number, seed = SEED): Promise<SimStack> {
  const loaded = await loadAssetModel(MODEL_PATH);
  const port = loaded.inputs?.supply_air_pressure;
  const model =
    airBar !== undefined && port
      ? {
          ...loaded,
          inputs: { ...loaded.inputs, supply_air_pressure: { ...port, default: airBar } },
        }
      : loaded;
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
  runtime.spawn("case-packer", 1);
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
  const model = runtime.getModel("case-packer");
  const fault = model?.faults?.find((f) => f.name === name);
  if (!fault) throw new Error(`Fault ${name} not found`);
  return fault;
}

describe("Case packer: boot live", () => {
  test("packs 10 cartons a case at about 2.79 cases a minute", async () => {
    const { graph, scheduler } = await createCasePackerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    const cases = collect(scheduler, graph, id, "cases_per_min", 60);
    expect(median(cases)).toBeGreaterThan(2.7);
    expect(median(cases)).toBeLessThan(2.9);
    expect(getVal(graph, id, "cartons_packed_per_min")).toBeGreaterThan(27);
    expect(getVal(graph, id, "cartons_packed_per_min")).toBeLessThan(29);
    expect(getBool(graph, id, "running")).toBe(true);
  });

  test("shop air, grip misses, case weight and tape sit at healthy values", async () => {
    const { graph, scheduler } = await createCasePackerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    // Tape boots 40 % used on the 100 m roll, so 60 % remains (read before the run advances it).
    expect(getVal(graph, id, "tape_remaining_pct")).toBeGreaterThan(55);
    expect(getVal(graph, id, "tape_remaining_pct")).toBeLessThan(65);
    expect(getVal(graph, id, "air_supply_bar")).toBeGreaterThan(6.4);
    expect(getVal(graph, id, "air_supply_bar")).toBeLessThan(6.6);
    expect(median(collect(scheduler, graph, id, "misgrip_pct", 30))).toBeLessThan(0.5);

    const weight = median(collect(scheduler, graph, id, "case_weight_kg", 30));
    // 10 cartons of 123.5 g and a 100.5 g case (94.5 g of board, 6 g of tape and label): 1.3355 kg,
    // within +/-0.02 kg (the noise term's own clamp).
    expect(weight).toBeGreaterThan(1.31);
    expect(weight).toBeLessThan(1.36);
    expect(median(collect(scheduler, graph, id, "weigh_reject_pct", 30))).toBeLessThan(0.6);
    expect(median(collect(scheduler, graph, id, "label_print_quality_pct", 30))).toBeGreaterThan(
      99.3,
    );
  });
});

describe("Case packer: low shop air", () => {
  test("grip misses rise to about 8 % at 4 bar shop air", async () => {
    const { graph, scheduler } = await createCasePackerStack(4);
    const id = getAssetId(graph);
    runTicks(scheduler, 60);

    expect(getVal(graph, id, "air_supply_bar")).toBeGreaterThan(3.9);
    expect(getVal(graph, id, "air_supply_bar")).toBeLessThan(4.1);
    // 0.3 % + 4 % x 2 bar below 6 bar is about 8.3 %, above the erector jam threshold of 6 %.
    const misgrip = median(collect(scheduler, graph, id, "misgrip_pct", 30));
    expect(misgrip).toBeGreaterThan(7.5);
    expect(misgrip).toBeLessThan(9);
  });
});

describe("Case packer: stopped state", () => {
  test("cases, weights and rejects read zero when stopped; tape and air hold", async () => {
    const { graph, runtime, scheduler } = await createCasePackerStack();
    const id = getAssetId(graph);
    runtime.setMemberValue(id, "run_command", false);
    runTicks(scheduler, 30);
    const tapeStopped = getVal(graph, id, "tape_used_pct");

    expect(getVal(graph, id, "cases_per_min")).toBe(0);
    expect(getVal(graph, id, "cartons_packed_per_min")).toBe(0);
    expect(getVal(graph, id, "misgrip_pct")).toBe(0);
    expect(getVal(graph, id, "case_weight_kg")).toBe(0);
    expect(getVal(graph, id, "weigh_reject_pct")).toBe(0);
    expect(getBool(graph, id, "running")).toBe(false);

    runTicks(scheduler, 240);
    expect(getVal(graph, id, "tape_used_pct")).toBeCloseTo(tapeStopped, 6);
    // The air supply is upstream of the machine, so it still reads the header pressure.
    expect(getVal(graph, id, "air_supply_bar")).toBeGreaterThan(6.4);
  });
});

describe("Case packer: tape", () => {
  test("tape use is about 2.5 % of a 100 m roll a minute at 2.79 cases a minute", async () => {
    const { graph, scheduler } = await createCasePackerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    const start = getVal(graph, id, "tape_used_pct");
    runTicks(scheduler, 60);
    const used = getVal(graph, id, "tape_used_pct") - start;

    // 0.9 m of tape per case: 2.79 cases x 0.9 m is about 2.5 m a minute, 2.5 % of the roll.
    expect(used).toBeGreaterThan(2.3);
    expect(used).toBeLessThan(2.7);
  });

  test("tape out stops the packer for four minutes and then it resumes", async () => {
    const { bus, graph, scheduler, faultEngine, runtime } = await createCasePackerStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    faultEngine.triggerFault(getNode(graph, id), getFault(runtime, "tape_out"), bus);
    runTicks(scheduler, 10);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    expect(getVal(graph, id, "cases_per_min")).toBe(0);

    runTicks(scheduler, 250);
    expect(getBool(graph, id, "fault_active")).toBe(false);
    expect(median(collect(scheduler, graph, id, "cases_per_min", 30))).toBeGreaterThan(2.7);
  });
});

describe("Case packer: end of life", () => {
  test("erector drive failure is gated on critical, stops the packer and has no duration", async () => {
    const { runtime } = await createCasePackerStack();
    const fault = getFault(runtime, "erector_drive_failure");
    expect(fault.trigger.lifecycle_stage).toBe("critical");
    expect(fault.production_effect).toBe("stop");
    expect(fault.effects.cases_per_min).not.toHaveProperty("duration_s");
  });
});
