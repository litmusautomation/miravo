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
 * Physical realism validation for the rotary-die-cutter model.
 *
 * Loads the built-in model through the full engine pipeline and asserts boot-live values,
 * stop behaviour, roll unwind and splice, and the die-wear precursor before its fault.
 *
 * Run: bun test tests/validation/physical/rotary-die-cutter-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/rotary-die-cutter.asset.yaml",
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

async function createCutterStack(
  seed = SEED,
  parameterOverrides: Readonly<Record<string, number>> = {},
): Promise<SimStack> {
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
  runtime.spawn("rotary-die-cutter", 1, { parameterOverrides });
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

function setRun(rt: AssetRuntime, id: string, running: boolean): void {
  rt.setMemberValue(id, "run_command", running);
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

describe("Die cutter: boot live", () => {
  test("cuts about 335 patches a minute from a partly used roll at boot", async () => {
    const { graph, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    const cuts = collect(scheduler, graph, id, "cuts_per_min", 60);
    const web = collect(scheduler, graph, id, "web_speed", 60);
    expect(median(cuts)).toBeGreaterThan(330);
    expect(median(cuts)).toBeLessThan(340);
    expect(median(web)).toBeGreaterThan(49);
    expect(median(web)).toBeLessThan(51.5);
    expect(getBool(graph, id, "running")).toBe(true);
    expect(getBool(graph, id, "fault_active")).toBe(false);
  });

  test("unwind diameter is about 850 mm with 420 m used of a 1500 m roll", async () => {
    const { graph, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);

    const diameter = collect(scheduler, graph, id, "unwind_diameter_mm", 20);
    expect(median(diameter)).toBeGreaterThan(840);
    expect(median(diameter)).toBeLessThan(865);
  });
});

describe("Die cutter: stopped state", () => {
  test("web speed, cut rate, tension and drive power read zero when stopped", async () => {
    const { graph, runtime, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    setRun(runtime, id, false);
    runTicks(scheduler, 30);

    expect(getVal(graph, id, "web_speed")).toBe(0);
    expect(getVal(graph, id, "cuts_per_min")).toBe(0);
    expect(getVal(graph, id, "web_tension")).toBe(0);
    expect(getVal(graph, id, "drive_power_kw")).toBe(0);
    expect(getBool(graph, id, "running")).toBe(false);
  });

  test("die temperature coasts from 45 degC toward its 30 degC bias when stopped", async () => {
    const { graph, runtime, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    setRun(runtime, id, false);
    runTicks(scheduler, 300);

    // First-order lag, tau 300 s: 30 + 15 x e^-1 is about 35.5 degC after one time constant.
    const temp = getVal(graph, id, "die_temperature");
    expect(temp).toBeGreaterThan(32);
    expect(temp).toBeLessThan(39);
  });
});

describe("Die cutter: multi-tick dynamics", () => {
  test("web unwinds about 50 m a minute at 50.25 m/min", async () => {
    const { graph, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    const start = getVal(graph, id, "web_on_roll_m");
    runTicks(scheduler, 60);
    const delta = getVal(graph, id, "web_on_roll_m") - start;

    expect(delta).toBeGreaterThan(49.5);
    expect(delta).toBeLessThan(51);
  });

  test("roll splices back to full diameter after the 1500 m roll runs out", async () => {
    const { graph, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    const before = getVal(graph, id, "unwind_diameter_mm");

    // 420 m used at boot; 1500 m is reached after about 1290 s at 50.25 m/min.
    runTicks(scheduler, 1310);
    const after = getVal(graph, id, "unwind_diameter_mm");
    expect(getVal(graph, id, "web_on_roll_m")).toBeLessThan(60);
    expect(after).toBeGreaterThan(950);
    expect(after).toBeGreaterThan(before);
  });

  test("web tension and drive power track web speed", async () => {
    const { graph, scheduler } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    // 45 N brake bias plus 1.2 N per m/min at 50.25 m/min is about 105 N.
    const tension = collect(scheduler, graph, id, "web_tension", 80);
    expect(median(tension)).toBeGreaterThan(98);
    expect(median(tension)).toBeLessThan(112);

    // 0.8 kW standby plus 11 kW x 0.55 x (50.25 / 50.25) is 6.85 kW.
    const power = collect(scheduler, graph, id, "drive_power_kw", 80);
    expect(median(power)).toBeGreaterThan(6.5);
    expect(median(power)).toBeLessThan(7.2);
  });
});

describe("Die cutter: die wear precursor", () => {
  test("register error and burr rejects rise during the 15-minute precursor, then the die fault holds them high", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);
    const burrBase = median(collect(scheduler, graph, id, "burr_reject_pct", 60));
    const registerBase = median(collect(scheduler, graph, id, "register_error_mm", 60));

    const node = graph.getNode(id);
    if (!node) throw new Error("No node");
    const fault = getFault(getModel(runtime, "rotary-die-cutter"), "die_wear");
    faultEngine.triggerFault(node, fault, bus, true);

    // Halfway through the precursor the multiplier is about 1.75 and the register offset about 0.06 mm.
    runTicks(scheduler, 420);
    const burrMid = median(collect(scheduler, graph, id, "burr_reject_pct", 30));
    const registerMid = median(collect(scheduler, graph, id, "register_error_mm", 30));
    expect(burrMid).toBeGreaterThan(burrBase * 1.4);
    expect(registerMid).toBeGreaterThan(registerBase + 0.03);
    expect(getBool(graph, id, "fault_active")).toBe(false);

    // After the precursor the fault is active: burr rejects run at three times the healthy level.
    runTicks(scheduler, 500);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    const burrFault = median(collect(scheduler, graph, id, "burr_reject_pct", 40));
    expect(burrFault).toBeGreaterThan(burrBase * 2.5);
  });
});

describe("Die cutter: web break", () => {
  test("web break stops the web and holds until the fault is cleared", async () => {
    const { bus, graph, runtime, scheduler, faultEngine } = await createCutterStack();
    const id = getAssetId(graph);
    runTicks(scheduler, 30);

    const node = graph.getNode(id);
    if (!node) throw new Error("No node");
    faultEngine.triggerFault(
      node,
      getFault(getModel(runtime, "rotary-die-cutter"), "web_break"),
      bus,
    );
    runTicks(scheduler, 10);
    expect(getBool(graph, id, "fault_active")).toBe(true);
    // Sensor noise floor of about 0.1 m/min remains on a faulted web speed.
    expect(median(collect(scheduler, graph, id, "web_speed", 20))).toBeLessThan(0.5);
    expect(median(collect(scheduler, graph, id, "web_tension", 20))).toBeLessThan(5);

    runtime.clearFault(id, "web_break");
    runTicks(scheduler, 60);
    expect(getBool(graph, id, "fault_active")).toBe(false);
    expect(getVal(graph, id, "web_speed")).toBeGreaterThan(45);
  });
});

describe("Die cutter: end of life", () => {
  test("die cylinder seizure is gated on critical and has no duration", async () => {
    const { runtime } = await createCutterStack();
    const fault = getFault(getModel(runtime, "rotary-die-cutter"), "die_cylinder_seizure");
    expect(fault.trigger.lifecycle_stage).toBe("critical");
    expect(fault.effects.web_speed).toMatchObject({ multiplier: 0 });
    expect(fault.effects.web_speed).not.toHaveProperty("duration_s");
  });
});

describe("Die cutter: readings hold the parameter ranges", () => {
  test("a 120 m/min web over a 20 mm pitch cuts 6000 patches a minute", async () => {
    const { graph, runtime, scheduler } = await createCutterStack(SEED, {
      rated_speed_m_min: 120,
      pitch_mm: 20,
    });
    const id = getAssetId(graph);
    runtime.setMemberValue(id, "speed_setpoint", 120);
    runTicks(scheduler, 90);
    expect(getVal(graph, id, "web_speed")).toBeGreaterThan(119);
    expect(getVal(graph, id, "cuts_per_min")).toBeGreaterThan(5900);
  });

  test("a 1500 mm roll on a 50 mm core reads a diameter above the old 1200 mm clamp", async () => {
    const { graph, scheduler } = await createCutterStack(SEED, {
      full_diameter_mm: 1500,
      core_diameter_mm: 50,
    });
    const id = getAssetId(graph);
    runTicks(scheduler, 5);
    // area-based: d^2 = 50^2 + (1500^2 - 50^2) x remaining fraction of the roll
    expect(getVal(graph, id, "unwind_diameter_mm")).toBeGreaterThan(1200);
    expect(getVal(graph, id, "unwind_diameter_mm")).toBeLessThan(1500);
  });
});
