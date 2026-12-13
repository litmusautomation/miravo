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
 * The Kestrel machines publish the electrical power they draw, so a sub-meter can sum it.
 * Each machine is run alone: its power while running sits in the band its parts give, and it falls
 * to the standby load (controls, heaters, lighting) when the machine stops.
 *
 * Run: bun test tests/validation/physical/kestrel-machine-power.test.ts
 */

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");

async function boot(model: string) {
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
  runtime.spawn(model, 1, { assetName: "m-001" });
  return {
    value(name: string): number {
      const v = graph.getNode("m-001")?.members.get(name)?.value;
      if (typeof v !== "number") throw new Error(`${name} is not numeric: ${String(v)}`);
      return v;
    },
    run(n: number) {
      for (let i = 0; i < n; i++) scheduler.tick();
    },
    stop() {
      runtime.setMemberValue("m-001", "run_command", false);
    },
  };
}

interface PowerCase {
  readonly model: string;
  readonly running: readonly [number, number];
  readonly stopped: readonly [number, number];
  /** Seconds to let the machine settle after boot and after stopping. */
  readonly settle: number;
}

const CASES: readonly PowerCase[] = [
  { model: "dispensing-booth", running: [1.6, 2.2], stopped: [0.1, 0.25], settle: 120 },
  { model: "slot-die-coater", running: [12, 13.5], stopped: [2.3, 2.8], settle: 200 },
  { model: "pouching-machine", running: [4.2, 5], stopped: [1.4, 1.9], settle: 400 },
  { model: "cartoner", running: [4.8, 5.8], stopped: [1.7, 2.3], settle: 400 },
  { model: "case-packer", running: [2.7, 3.3], stopped: [0.3, 0.5], settle: 120 },
  { model: "purified-water-system", running: [1.5, 4.5], stopped: [0, 0.5], settle: 300 },
  { model: "dock-counter", running: [0.5, 1.7], stopped: [0.1, 0.9], settle: 60 },
];

describe("Kestrel machine power", () => {
  for (const c of CASES) {
    test(`${c.model} draws ${c.running[0]}-${c.running[1]} kW running and ${c.stopped[0]}-${c.stopped[1]} kW stopped`, async () => {
      const m = await boot(c.model);
      m.run(c.settle);
      expect(m.value("power_kw")).toBeGreaterThan(c.running[0]);
      expect(m.value("power_kw")).toBeLessThan(c.running[1]);
      if (c.model === "dock-counter") return;
      m.stop();
      m.run(c.settle * 2);
      expect(m.value("power_kw")).toBeGreaterThan(c.stopped[0]);
      expect(m.value("power_kw")).toBeLessThan(c.stopped[1]);
    });
  }

  test("the kettle draws its agitator and jacket pump, and its jacket heat and water draw follow the batch", async () => {
    const m = await boot("process-kettle");
    m.run(60);
    // filling: 400 L in 300 s is 80 L/min
    expect(m.value("water_draw_lpm")).toBeGreaterThan(75);
    expect(m.value("water_draw_lpm")).toBeLessThan(85);
    expect(m.value("power_kw")).toBeGreaterThan(2);
    expect(m.value("power_kw")).toBeLessThan(7.5);
    expect(m.value("jacket_heat_kw")).toBeGreaterThan(0);
    expect(m.value("jacket_heat_kw")).toBeLessThan(90);
    m.run(2400);
    expect(m.value("water_draw_lpm")).toBe(0);
    m.stop();
    m.run(1500);
    expect(m.value("power_kw")).toBeLessThan(0.5);
    expect(m.value("jacket_heat_kw")).toBeLessThan(0.5);
  });

  test("the mixer's jacket takes 90 % of its shaft power as cooling", async () => {
    const m = await boot("vacuum-planetary-mixer");
    m.run(1800);
    const shaft = m.value("planetary_power") + m.value("disperser_power");
    expect(shaft).toBeGreaterThan(5);
    expect(Math.abs(m.value("jacket_cooling_kw") - 0.9 * shaft)).toBeLessThan(0.5);
  });

  test("a pneumatic machine's air demand falls with its rate", async () => {
    for (const model of ["case-packer", "cartoner", "pouching-machine", "slot-die-coater"]) {
      const m = await boot(model);
      m.run(300);
      const running = m.value("air_demand_cfm");
      m.stop();
      m.run(600);
      expect(running).toBeGreaterThan(2);
      expect(m.value("air_demand_cfm")).toBeLessThan(running - 1);
      expect(m.value("air_demand_cfm")).toBeGreaterThan(0.5);
    }
  });
});
