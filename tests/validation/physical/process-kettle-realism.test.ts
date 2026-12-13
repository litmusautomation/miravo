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

async function boot() {
  const model = await loadAssetModel(
    resolve(import.meta.dir, "../../../packages/content/models/process-kettle.asset.yaml"),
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
  runtime.spawn("process-kettle", 1);
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No kettle spawned");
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

describe("Process kettle", () => {
  test("agitator seal wear increases current first as a precursor and then as a fault", async () => {
    const s = await boot();
    s.run(400);
    const baseline = s.value("agitator_current");
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "agitator_seal_wear");
    if (!node || !fault) throw new Error("Missing kettle or seal fault");
    s.faults.triggerFault(node, fault, s.bus, true);
    s.run(550);
    expect(node.activeFaults.has(fault.name)).toBe(false);
    expect(s.value("agitator_current")).toBeGreaterThan(baseline * 1.06);
    s.run(60);
    expect(node.activeFaults.has(fault.name)).toBe(true);
    expect(s.value("agitator_current")).toBeGreaterThan(baseline * 1.25);
  });

  test("reaches the 80 degree target and preserves its charge and phase on stop", async () => {
    const s = await boot();
    s.run(2000);
    expect(s.value("batch_phase")).toBe(3);
    expect(s.value("product_temperature")).toBeGreaterThan(78);
    expect(s.value("product_temperature")).toBeLessThan(82);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(300);
    expect(s.value("fill_volume")).toBeGreaterThan(390);
    s.runtime.setMemberValue(s.id, "run_command", true);
    s.run(1);
    expect(s.value("batch_phase")).toBe(3);
  });

  test("fills and heats a batch, loses heat on valve failure, and cools after stopping", async () => {
    const s = await boot();
    s.run(10);
    expect(s.value("agitator_speed")).toBeGreaterThan(70);
    expect(s.value("product_temperature")).toBeGreaterThan(60);
    expect(s.value("batch_phase")).toBe(1);
    s.run(500);
    expect(s.value("batch_phase")).toBe(2);
    expect(s.value("fill_volume")).toBeGreaterThan(390);
    expect(s.value("level_percent")).toBeGreaterThan(78);
    const hot = s.value("product_temperature");
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "heating_valve_stuck");
    if (!node || !fault) throw new Error("Missing kettle or fault");
    s.faults.triggerFault(node, fault, s.bus);
    s.run(600);
    expect(s.value("jacket_valve")).toBeLessThan(1);
    expect(s.value("product_temperature")).toBeLessThan(hot - 10);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(1);
    expect(s.value("agitator_speed")).toBeGreaterThan(60);
    s.run(60);
    expect(s.value("agitator_speed")).toBeLessThan(1);
    s.run(1800);
    expect(s.value("product_temperature")).toBeLessThan(30);
  });
});
