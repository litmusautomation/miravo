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

const FLOW = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "flow" },
  members: {
    racks: { kind: "variable", data_type: "UInt32", access: "readwrite", default: 0 },
    cycle: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 },
  },
});

async function boot(
  bindRacks = false,
  parameterOverrides: Record<string, number> = {},
  bindCycle = false,
) {
  const model = await loadAssetModel(
    resolve(import.meta.dir, "../../../packages/content/models/slot-die-coater.asset.yaml"),
  );
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(42), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: 1 },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(FLOW);
  runtime.spawn("flow", 1, { assetName: "flow-001" });
  runtime.spawn("slot-die-coater", 1, {
    assetName: "coater-001",
    parameterOverrides,
    ...(bindRacks ? { inputBindings: { rack_count: { asset: "flow-001", member: "racks" } } } : {}),
    ...(bindCycle
      ? { inputBindings: { cycle_progress: { asset: "flow-001", member: "cycle" } } }
      : {}),
  });
  const id = "coater-001";
  if (!id) throw new Error("No coater spawned");
  const value = (name: string) => {
    const v = graph.getNode(id)?.members.get(name)?.value;
    if (typeof v !== "number") throw new Error(`${name} is not numeric: ${v}`);
    return v;
  };
  const run = (n: number) => {
    for (let i = 0; i < n; i++) scheduler.tick();
  };
  return { model, bus, graph, faults, runtime, id, value, run };
}

describe("Slot-die coater", () => {
  test("tension drift moves the web edge before tension rises", async () => {
    const s = await boot();
    const control = await boot();
    s.run(20);
    control.run(20);
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "tension_drift");
    if (!node || !fault) throw new Error("Missing coater or tension fault");
    s.faults.triggerFault(node, fault, s.bus, true);
    s.run(550);
    control.run(550);
    expect(node.activeFaults.has(fault.name)).toBe(false);
    expect(s.value("edge_position")).toBeGreaterThan(control.value("edge_position") + 0.4);
    s.run(60);
    control.run(60);
    expect(node.activeFaults.has(fault.name)).toBe(true);
    expect(s.value("unwind_tension")).toBeGreaterThan(control.value("unwind_tension") * 1.25);
    expect(s.value("edge_position")).toBeGreaterThan(control.value("edge_position") + 1.9);
  });

  test("roll and rack progress pause while stopped and resume with the line", async () => {
    const s = await boot();
    s.run(100);
    const roll = s.value("roll_fraction");
    const rack = s.value("rack_progress");
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(120);
    expect(s.value("roll_fraction")).toBe(roll);
    expect(s.value("rack_progress")).toBe(rack);
    expect(s.value("coat_weight_measured")).toBe(0);
    s.runtime.setMemberValue(s.id, "run_command", true);
    s.run(60);
    expect(s.value("roll_fraction")).toBeGreaterThan(roll);
    expect(s.value("rack_progress")).toBeGreaterThan(rack);
  });

  test("coats at line speed, changes rolls, reports streaks and coasts on stop", async () => {
    const s = await boot();
    s.run(10);
    expect(s.value("line_speed")).toBeGreaterThan(19);
    expect(s.value("coat_weight_measured")).toBeGreaterThan(95);
    expect(s.value("coat_weight_measured")).toBeLessThan(105);
    expect(s.value("unwind_tension")).toBeGreaterThan(95);
    const diameter = s.value("roll_diameter");
    s.run(1200);
    expect(s.value("roll_diameter")).toBeGreaterThan(diameter + 30);
    s.run(1300);
    expect(s.value("roll_diameter")).toBeLessThan(diameter + 20);
    expect(s.value("rack_progress")).toBeGreaterThan(10);
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "die_streak");
    if (!node || !fault) throw new Error("Missing coater or fault");
    s.faults.triggerFault(node, fault, s.bus);
    s.run(10);
    expect(s.value("coat_weight_cv")).toBeGreaterThan(7);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(1);
    expect(s.value("line_speed")).toBeGreaterThan(18);
    s.run(60);
    expect(s.value("line_speed")).toBeLessThan(0.1);
    s.run(600);
    expect(s.value("web_temperature")).toBeLessThan(23);
  });

  test("unbound, the rack progress runs free and wraps at 100 %", async () => {
    // a 100 m roll at 20 m/min winds a rack of ten in 3,000 s
    const s = await boot(false, { roll_length_m: 100 });
    const seen: number[] = [];
    for (let i = 0; i < 3300; i++) {
      s.run(1);
      seen.push(s.value("rack_progress"));
    }
    expect(Math.max(...seen)).toBeLessThanOrEqual(100);
    expect(seen.some((v, k) => k > 0 && v < (seen[k - 1] ?? 0) - 90)).toBe(true);
    expect(s.value("rack_progress")).toBeLessThan(15);
  });

  test("bound to the flow's rack count, progress restarts on each handed-on rack and holds until it comes", async () => {
    const s = await boot(true, { roll_length_m: 100 });
    s.run(100);
    const early = s.value("rack_progress");
    expect(early).toBeGreaterThan(4);
    expect(early).toBeLessThan(7);
    // the roll in progress is the rack's progress through its ten rolls
    expect(s.value("roll_fraction")).toBeCloseTo((early / 10) % 1, 2);
    // a rack the flow is slow to hand on holds at 99.9 % rather than wrapping
    s.run(3500);
    expect(s.value("rack_progress")).toBeCloseTo(99.9, 1);
    s.runtime.setMemberValue("flow-001", "racks", 1);
    s.run(2);
    expect(s.value("rack_progress")).toBeLessThan(0.5);
    s.run(500);
    const mid = s.value("rack_progress");
    expect(mid).toBeGreaterThan(10);
    expect(mid).toBeLessThan(20);
    // a second hand-over is a second restart, however far the web has run
    s.runtime.setMemberValue("flow-001", "racks", 2);
    s.run(2);
    expect(s.value("rack_progress")).toBeLessThan(0.5);
  });

  test("bound to the flow's cycle progress, rack and roll position follow the cycle, not the web speed", async () => {
    const s = await boot(false, {}, true);
    s.runtime.setMemberValue("flow-001", "cycle", 0.25);
    s.run(5);
    expect(s.value("rack_progress")).toBeCloseTo(25, 1);
    expect(s.value("roll_fraction")).toBeCloseTo(0.5, 1);
    // a slower web does not move the rack position: the flow's cycle owns it
    s.runtime.setParameter(s.id, "line_speed_m_min", 10);
    s.run(600);
    expect(s.value("rack_progress")).toBeCloseTo(25, 1);
    // a finished rack waiting for downstream room holds at 99.9 %, and a new cycle starts at 0
    s.runtime.setMemberValue("flow-001", "cycle", 1);
    s.run(2);
    expect(s.value("rack_progress")).toBeCloseTo(99.9, 1);
    s.runtime.setMemberValue("flow-001", "cycle", 0);
    s.run(2);
    expect(s.value("rack_progress")).toBe(0);
  });

  test("a 5000 m roll of 1 mm web winds past 2 m and the diameter reading follows it", async () => {
    const s = await boot(false, { roll_length_m: 5000, web_thickness_mm: 1 }, true);
    s.runtime.setMemberValue("flow-001", "cycle", 0.49);
    s.run(5);
    expect(s.value("roll_fraction")).toBeCloseTo(0.9, 1);
    // sqrt(150^2 + 4000 x 1 x 5000 x 0.9 / pi) = 2398 mm
    expect(s.value("roll_diameter")).toBeGreaterThan(2350);
    expect(s.value("roll_diameter")).toBeLessThan(2450);
    s.runtime.setMemberValue("flow-001", "cycle", 0.499);
    s.run(5);
    expect(s.value("roll_diameter")).toBeGreaterThan(2500);
  });

  test("the drive power reading holds the full parameter range: a 60 kW drive at line speed draws over 60 kW", async () => {
    const s = await boot(false, { drive_power_kw: 60, line_speed_m_min: 100 });
    s.run(400);
    expect(s.value("line_speed")).toBeGreaterThan(99);
    expect(s.value("power_kw")).toBeGreaterThan(64);
    expect(s.value("power_kw")).toBeLessThan(66);
  });
});
