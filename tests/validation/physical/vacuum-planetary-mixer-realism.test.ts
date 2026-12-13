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
    resolve(import.meta.dir, "../../../packages/content/models/vacuum-planetary-mixer.asset.yaml"),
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
  runtime.spawn("vacuum-planetary-mixer", 1);
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No mixer spawned");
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

describe("Vacuum planetary mixer", () => {
  test("gearbox wear increases torque during the precursor and the fault", async () => {
    const s = await boot();
    const control = await boot();
    s.run(400);
    control.run(400);
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "gearbox_wear");
    if (!node || !fault) throw new Error("Missing mixer or gearbox fault");
    s.faults.triggerFault(node, fault, s.bus, true);
    s.run(550);
    control.run(550);
    expect(node.activeFaults.has(fault.name)).toBe(false);
    expect(s.value("planetary_torque")).toBeGreaterThan(control.value("planetary_torque") * 1.06);
    s.run(60);
    control.run(60);
    expect(node.activeFaults.has(fault.name)).toBe(true);
    expect(s.value("planetary_torque")).toBeGreaterThan(control.value("planetary_torque") * 1.25);
  });

  test("pot-life clock continues while a finished batch is held during a stop", async () => {
    const s = await boot();
    s.run(3400);
    expect(s.value("batch_phase")).toBe(5);
    const held = s.value("hold_seconds");
    expect(held).toBeGreaterThan(90);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(120);
    expect(s.value("hold_seconds")).toBeGreaterThan(held + 110);
    expect(s.value("batch_weight")).toBeGreaterThan(390);
    s.runtime.setMemberValue(s.id, "run_command", true);
    s.run(1);
    expect(s.value("batch_phase")).toBe(5);
    s.run(450);
    expect(s.value("batch_phase")).toBe(6);
    // the batch stays in the vessel through transfer; it empties when the next charge starts
    expect(s.value("batch_weight")).toBeGreaterThan(390);
    expect(s.value("hold_seconds")).toBeGreaterThan(held + 500);
  });

  test("mixes a batch, pulls vacuum, responds to a leak and coasts on stop", async () => {
    const s = await boot();
    s.run(10);
    expect(s.value("planetary_speed")).toBeGreaterThan(40);
    expect(s.value("product_temperature")).toBeGreaterThan(20);
    expect(s.value("batch_phase")).toBe(1);
    s.run(500);
    expect(s.value("batch_weight")).toBeGreaterThan(390);
    expect(s.value("batch_phase")).toBe(2);
    expect(s.value("disperser_speed")).toBeGreaterThan(900);
    const viscosity = s.value("viscosity_proxy");
    s.run(2100);
    expect(s.value("viscosity_proxy")).toBeGreaterThan(viscosity + 0.2);
    expect(s.value("batch_phase")).toBe(4);
    expect(s.value("vacuum_pressure")).toBeLessThan(0.3);
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "vacuum_leak");
    if (!node || !fault) throw new Error("Missing mixer or fault");
    s.faults.triggerFault(node, fault, s.bus);
    s.run(10);
    expect(s.value("vacuum_pressure")).toBeGreaterThan(0.5);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(1);
    expect(s.value("planetary_speed")).toBeGreaterThan(40);
    s.run(60);
    expect(s.value("planetary_speed")).toBeLessThan(1);
    expect(s.value("disperser_speed")).toBeLessThan(1);
  });
});
