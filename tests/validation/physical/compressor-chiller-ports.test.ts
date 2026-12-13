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
 * The optional ports a plant template binds: a compressor loads and unloads on a shared header
 * pressure, and a chiller carries the cooling its consumers draw. Unbound, both keep the
 * behavior every other template relies on.
 *
 * Run: bun test tests/validation/physical/compressor-chiller-ports.test.ts
 */

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");

const SOURCE = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "source" },
  members: { value: { kind: "variable", data_type: "Double", access: "readwrite", default: 0 } },
});

async function boot(
  model: string,
  bindings: Readonly<Record<string, { asset: string; member: string }>>,
  parameterOverrides: Readonly<Record<string, number>> = {},
) {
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
  runtime.registerModel(await loadAssetModel(resolve(MODELS_DIR, `${model}.asset.yaml`)));
  runtime.registerModel(SOURCE);
  runtime.spawn("source", 1, { assetName: "source-001" });
  runtime.spawn(model, 1, { assetName: "m-001", inputBindings: bindings, parameterOverrides });
  return {
    value(name: string): number {
      const v = graph.getNode("m-001")?.members.get(name)?.value;
      if (typeof v !== "number") throw new Error(`${name} is not numeric: ${String(v)}`);
      return v;
    },
    set(value: number) {
      runtime.setMemberValue("source-001", "value", value);
    },
    run(n: number) {
      for (let i = 0; i < n; i++) scheduler.tick();
    },
  };
}

describe("Air compressor on a shared header", () => {
  const bound = { header_pressure_in: { asset: "source-001", member: "value" } };

  test("loads below its load pressure, unloads above its unload pressure and holds between", async () => {
    const m = await boot("air-compressor", bound);
    m.set(8.8);
    m.run(10);
    expect(m.value("compressor_load_tag")).toBe(0);
    m.set(7.0);
    m.run(5);
    expect(m.value("compressor_load_tag")).toBe(1);
    m.set(8.0);
    m.run(5);
    expect(m.value("compressor_load_tag")).toBe(1);
    m.set(8.8);
    m.run(5);
    expect(m.value("compressor_load_tag")).toBe(0);
    m.set(8.0);
    m.run(5);
    expect(m.value("compressor_load_tag")).toBe(0);
  });

  test("reports the shared header as its own header pressure", async () => {
    const m = await boot("air-compressor", bound);
    m.set(8.1);
    m.run(300);
    expect(m.value("header_pressure")).toBeGreaterThan(8.0);
    expect(m.value("header_pressure")).toBeLessThan(8.2);
  });

  test("a lag unit with lower setpoints stays unloaded while the header sits above them", async () => {
    const lag = await boot("air-compressor", bound, { load_pressure: 7.2, unload_pressure: 8.2 });
    lag.set(8.3);
    lag.run(5);
    expect(lag.value("compressor_load_tag")).toBe(0);
    // the lead's 7.5 bar load point is above the lag's 7.2, so the lag does not follow it down to 7.4
    lag.set(7.4);
    lag.run(5);
    expect(lag.value("compressor_load_tag")).toBe(0);
    lag.set(7.1);
    lag.run(5);
    expect(lag.value("compressor_load_tag")).toBe(1);
  });

  test("unbound it keeps its own header between its setpoints", async () => {
    const m = await boot("air-compressor", {});
    m.run(600);
    expect(m.value("header_pressure")).toBeGreaterThan(6.5);
    expect(m.value("header_pressure")).toBeLessThan(9.2);
  });
});

describe("Industrial chiller load", () => {
  const bound = { load_demand_kw: { asset: "source-001", member: "value" } };

  test("carries the bound consumers' cooling as a share of its capacity", async () => {
    const m = await boot("industrial-chiller", bound, { cooling_capacity_kw: 75 });
    m.set(30);
    m.run(600);
    expect(m.value("cooling_load_pu")).toBeCloseTo(0.4, 2);
    expect(m.value("cooling_load_kw")).toBeGreaterThan(29);
    expect(m.value("cooling_load_kw")).toBeLessThan(31);
    m.set(7.5);
    m.run(600);
    expect(m.value("cooling_load_pu")).toBeCloseTo(0.1, 2);
  });

  test("carries nothing when its consumers draw nothing", async () => {
    const m = await boot("industrial-chiller", bound, { cooling_capacity_kw: 75 });
    m.set(0);
    m.run(300);
    expect(m.value("cooling_load_pu")).toBe(0);
  });

  test("unbound it carries the loop's base load as before", async () => {
    const m = await boot("industrial-chiller", {}, { cooling_capacity_kw: 75 });
    m.run(600);
    expect(m.value("cooling_load_pu")).toBeGreaterThan(0.3);
    expect(m.value("cooling_load_pu")).toBeLessThan(0.7);
  });
});
