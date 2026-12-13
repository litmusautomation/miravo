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

async function boot(overrides: Record<string, number> = {}) {
  const model = await loadAssetModel(
    resolve(import.meta.dir, "../../../packages/content/models/dispensing-booth.asset.yaml"),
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
  runtime.spawn("dispensing-booth", 1, {
    parameterOverrides: { target_weight_kg: 30, ...overrides },
  });
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No booth spawned");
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

describe("Dispensing booth", () => {
  test("filter loading raises pressure before airflow falls", async () => {
    const s = await boot();
    s.run(20);
    const baseline = s.value("hepa_filter_dp");
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "filter_loading");
    if (!node || !fault) throw new Error("Missing booth or filter fault");
    s.faults.triggerFault(node, fault, s.bus, true);
    s.run(550);
    expect(node.activeFaults.has(fault.name)).toBe(false);
    expect(s.value("hepa_filter_dp")).toBeGreaterThan(baseline * 1.06);
    s.run(60);
    expect(node.activeFaults.has(fault.name)).toBe(true);
    expect(s.value("hepa_filter_dp")).toBeGreaterThan(baseline * 1.15);
    expect(s.value("downflow_velocity")).toBeLessThan(0.4);
  });

  test("pauses the kit clock when stopped and resumes the weighing", async () => {
    const s = await boot();
    s.run(40);
    const weight = s.value("scale_net_weight");
    const position = s.value("kit_position");
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(150);
    expect(s.value("kit_position")).toBe(position);
    expect(s.value("scale_net_weight")).toBeLessThan(0.1);
    s.runtime.setMemberValue(s.id, "run_command", true);
    s.run(1);
    expect(s.value("scale_net_weight")).toBeGreaterThan(weight);
    expect(s.value("scale_net_weight")).toBeLessThan(weight + 1);
  });

  test("weighs portions_per_kit portions of the target weight over cycle_s on its own clock", async () => {
    const s = await boot({ portions_per_kit: 8, cycle_s: 800 });
    const peaks: number[] = [];
    let above = false;
    let done = 0;
    for (let t = 0; t < 790; t++) {
      s.run(1);
      const w = s.value("scale_net_weight");
      if (w > 29.5 && !above) peaks.push(t);
      above = w > 29.5;
      done = Math.max(done, s.value("portions_done"));
    }
    expect(peaks.length).toBe(8);
    expect(peaks[1] - peaks[0]).toBeGreaterThan(98);
    expect(peaks[1] - peaks[0]).toBeLessThan(102);
    expect(done).toBe(8);
    s.run(15);
    expect(s.value("kit_progress")).toBeLessThan(15);
  });

  test("weighs each kit while the fan runs, reports exposure, and coasts after stop", async () => {
    const s = await boot();
    s.run(10);
    expect(s.value("downflow_velocity")).toBeGreaterThan(0.4);
    expect(s.value("booth_differential_pressure")).toBeLessThan(-12);
    expect(s.value("hepa_filter_dp")).toBeGreaterThan(230);
    expect(s.value("scale_net_weight")).toBeLessThan(10);
    s.run(70);
    expect(s.value("scale_net_weight")).toBeGreaterThan(29.8);
    expect(s.value("scale_gross_weight")).toBeGreaterThan(31.8);
    expect(s.graph.getNode(s.id)?.members.get("within_tolerance")?.value).toBe(true);
    s.run(50);
    expect(s.value("kit_progress")).toBe(25);
    expect(s.value("scale_net_weight")).toBeLessThan(10);
    const node = s.graph.getNode(s.id);
    const fault = s.model.faults?.find((f) => f.name === "powder_exposure_excursion");
    if (!node || !fault) throw new Error("Missing booth or fault");
    s.faults.triggerFault(node, fault, s.bus);
    s.run(10);
    expect(s.value("powder_exposure")).toBeGreaterThan(0.4);
    s.runtime.setMemberValue(s.id, "run_command", false);
    s.run(1);
    expect(s.value("downflow_velocity")).toBeGreaterThan(0.3);
    s.run(60);
    expect(s.value("downflow_velocity")).toBeLessThan(0.01);
    expect(Math.abs(s.value("booth_differential_pressure"))).toBeLessThan(1);
  });
});
