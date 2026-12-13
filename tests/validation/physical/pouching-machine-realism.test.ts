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
 * Physical realism validation for the pouching-machine model.
 *
 * Loads the built-in model through the full engine pipeline and asserts boot-live values,
 * stop behaviour, seal-jaw response to setpoint, the jaw heater drift precursor and its
 * seal-integrity rejects, and the film splice stop.
 *
 * Run: bun test tests/validation/physical/pouching-machine-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/pouching-machine.asset.yaml",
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

async function createPouchStack(seed = SEED): Promise<SimStack> {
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
  runtime.spawn("pouching-machine", 1);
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
  const model = runtime.getModel("pouching-machine");
  const fault = model?.faults?.find((f) => f.name === name);
  if (!fault) throw new Error(`Fault ${name} not found`);
  return fault;
}

describe("Pouching machine: boot live", () => {
  test("runs at about 335 pouches a minute with jaws at setpoint", async () => {
    const { graph, scheduler } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    const pouches = collect(scheduler, graph, id, "pouches_per_min", 60);
    expect(median(pouches)).toBeGreaterThan(330);
    expect(median(pouches)).toBeLessThan(340);

    const jaw1 = collect(scheduler, graph, id, "seal_jaw_1_temp", 30);
    const jaw2 = collect(scheduler, graph, id, "seal_jaw_2_temp", 30);
    expect(median(jaw1)).toBeGreaterThan(178);
    expect(median(jaw1)).toBeLessThan(182);
    expect(median(jaw2)).toBeGreaterThan(177);
    expect(median(jaw2)).toBeLessThan(181);
    expect(getBool(graph, id, "running")).toBe(true);
  });

  test("seal pressure, code quality and seal rejects sit at healthy values", async () => {
    const { graph, scheduler } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    expect(median(collect(scheduler, graph, id, "seal_pressure", 60))).toBeGreaterThan(3.9);
    expect(median(collect(scheduler, graph, id, "seal_pressure", 60))).toBeLessThan(4.5);
    expect(median(collect(scheduler, graph, id, "code_print_quality_pct", 60))).toBeGreaterThan(
      99.3,
    );
    // 0.15 % floor plus 0.4 % per degC the cooler jaw sits below setpoint (0.5 degC here).
    expect(median(collect(scheduler, graph, id, "seal_reject_pct", 60))).toBeLessThan(0.6);
  });
});

describe("Pouching machine: stopped state", () => {
  test("pouch rate, seal pressure and rejects read zero when stopped; jaws stay hot", async () => {
    const { graph, runtime, scheduler } = await createPouchStack();
    const id = getAssetId(graph);
    runtime.setMemberValue(id, "run_command", false);
    runTicks(scheduler, 120);

    expect(getVal(graph, id, "pouches_per_min")).toBe(0);
    expect(getVal(graph, id, "seal_pressure")).toBe(0);
    expect(getVal(graph, id, "code_reject_pct")).toBe(0);
    expect(getVal(graph, id, "film_tension_n")).toBe(0);
    expect(getBool(graph, id, "running")).toBe(false);
    // Heaters stay on in standby, so the jaws hold setpoint.
    expect(getVal(graph, id, "seal_jaw_1_temp")).toBeGreaterThan(175);
  });
});

describe("Pouching machine: setpoint response", () => {
  test("jaw 1 follows a 10 degC setpoint change with a 90 s time constant", async () => {
    const { graph, runtime, scheduler } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    runtime.setMemberValue(id, "seal_setpoint_degc", 170);
    // After one time constant (90 s) the jaw has covered 63 % of the 10 degC step.
    runTicks(scheduler, 75);
    const early = collect(scheduler, graph, id, "seal_jaw_1_temp", 30);
    expect(median(early)).toBeGreaterThan(173);
    expect(median(early)).toBeLessThan(175.5);
    // Five time constants on it has settled.
    runTicks(scheduler, 420);
    const settled = collect(scheduler, graph, id, "seal_jaw_1_temp", 30);
    expect(median(settled)).toBeGreaterThan(169);
    expect(median(settled)).toBeLessThan(171);
  });
});

describe("Pouching machine: jaw heater drift", () => {
  test("jaw 1 sags over the 10-minute precursor, then seal rejects rise above 4 %", async () => {
    const { bus, graph, scheduler, faultEngine, runtime } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);
    expect(median(collect(scheduler, graph, id, "seal_reject_pct", 30))).toBeLessThan(0.6);

    faultEngine.triggerFault(getNode(graph, id), getFault(runtime, "jaw_heater_drift"), bus, true);

    // Halfway through the precursor the jaw is about 2 degC low: rejects are still near baseline.
    runTicks(scheduler, 300);
    const jaw1Mid = median(collect(scheduler, graph, id, "seal_jaw_1_temp", 30));
    expect(jaw1Mid).toBeGreaterThan(176.5);
    expect(jaw1Mid).toBeLessThan(179.5);

    // Precursor complete at 600 s; the 14 degC drop ramps in over 300 s after that.
    runTicks(scheduler, 600);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    runTicks(scheduler, 300);
    const jaw1Fault = median(collect(scheduler, graph, id, "seal_jaw_1_temp", 30));
    expect(jaw1Fault).toBeGreaterThan(163);
    expect(jaw1Fault).toBeLessThan(169);
    // 0.15 % + 0.4 % x 14 degC is about 5.8 % seal rejects.
    const rejects = median(collect(scheduler, graph, id, "seal_reject_pct", 30));
    expect(rejects).toBeGreaterThan(4);
    expect(rejects).toBeLessThan(7);
  });
});

describe("Pouching machine: film splice", () => {
  test("film splice stops pouching and spikes film tension for two minutes", async () => {
    const { bus, graph, scheduler, faultEngine, runtime } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);
    const tensionBase = median(collect(scheduler, graph, id, "film_tension_n", 30));

    faultEngine.triggerFault(getNode(graph, id), getFault(runtime, "film_splice"), bus);
    runTicks(scheduler, 10);
    expect(getVal(graph, id, "pouches_per_min")).toBe(0);
    expect(median(collect(scheduler, graph, id, "film_tension_n", 20))).toBeGreaterThan(
      tensionBase * 1.4,
    );

    runTicks(scheduler, 130);
    expect(getBool(graph, id, "fault_active")).toBe(false);
    expect(median(collect(scheduler, graph, id, "pouches_per_min", 30))).toBeGreaterThan(330);
  });

  test("film roll diameter falls as film is drawn off a 1800 m roll", async () => {
    const { graph, scheduler } = await createPouchStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    const start = getVal(graph, id, "film_roll_diameter_mm");
    // 0.67 m/s of film draws the roll down by about 400 m over ten minutes.
    runTicks(scheduler, 600);
    expect(getVal(graph, id, "film_roll_diameter_mm")).toBeLessThan(start - 40);
  });
});

describe("Pouching machine: end of life", () => {
  test("seal bar burnout is gated on critical, stops the machine and has no duration", async () => {
    const { runtime } = await createPouchStack();
    const fault = getFault(runtime, "seal_bar_burnout");
    expect(fault.trigger.lifecycle_stage).toBe("critical");
    expect(fault.production_effect).toBe("stop");
    expect(fault.effects.pouches_per_min).not.toHaveProperty("duration_s");
  });
});
