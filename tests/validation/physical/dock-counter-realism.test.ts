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
 * Physical realism validation for the dock-counter model.
 *
 * Loads the built-in dock counter through the engine pipeline with a stub case packer bound to its
 * cases_in input. Asserts the trailer and door schedule, the case balance (cases in equal cases
 * loaded plus cases staged), the scanner's read and no-read split, and the dock light.
 *
 * Run: bun test tests/validation/physical/dock-counter-realism.test.ts
 */

const MODEL_PATH = resolve(
  import.meta.dir,
  "../../../packages/content/models/dock-counter.asset.yaml",
);

const SEED = 42;
const TICK_MS = 1000;
const MINUTE = 60;

const PACKER = AssetModelSchema.parse({
  schema_version: "2",
  model: { name: "packer" },
  members: {
    cases_per_min: { kind: "variable", data_type: "Double", access: "readwrite", default: 40 },
    shipped: { kind: "variable", data_type: "UInt32", access: "readwrite", default: 0 },
    queue: { kind: "variable", data_type: "Double", access: "readwrite", default: 500 },
  },
});

interface Stack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly id: string;
  readonly bus: ReturnType<typeof createEventBus>;
  readonly faultEngine: FaultEngine;
}

async function createStack(
  bindShipped = false,
  timeMultiplier = MINUTE,
  parameterOverrides: Readonly<Record<string, number>> = {},
  bindQueue = false,
): Promise<Stack> {
  const model = await loadAssetModel(MODEL_PATH);
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(SEED), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.registerModel(PACKER);
  runtime.spawn("packer", 1, { assetName: "packer-001" });
  runtime.spawn("dock-counter", 1, {
    assetName: "dock-001",
    parameterOverrides,
    inputBindings: {
      cases_in: { asset: "packer-001", member: "cases_per_min" },
      ...(bindShipped ? { cases_shipped: { asset: "packer-001", member: "shipped" } } : {}),
      ...(bindQueue ? { staged_cases: { asset: "packer-001", member: "queue" } } : {}),
    },
  });
  return { graph, runtime, scheduler, id: "dock-001", bus, faultEngine };
}

function val(s: Stack, member: string): number {
  const v = s.graph.getNode(s.id)?.members.get(member)?.value;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "number") throw new Error(`${member} not numeric: ${String(v)}`);
  return v;
}

function mean(a: readonly number[]): number {
  return a.reduce((sum, v) => sum + v, 0) / a.length;
}

describe("Dock counter: trailer, door and light", () => {
  test("a trailer is docked 45 minutes in every 2 hours, and the door is open for that time", async () => {
    const s = await createStack();
    let open = 0;
    let trailer = 0;
    const ticks = 240;
    for (let i = 0; i < ticks; i++) {
      s.scheduler.tick();
      open += val(s, "door_open");
      trailer += val(s, "trailer_present");
    }
    expect(open / ticks).toBeGreaterThan(0.35);
    expect(open / ticks).toBeLessThan(0.4);
    expect(trailer / ticks).toBeGreaterThan(0.35);
    expect(trailer / ticks).toBeLessThan(0.4);
  });

  test("the dock light is full with a trailer docked and drops to its 20 % night setting after it leaves", async () => {
    const s = await createStack();
    s.scheduler.tick();
    // Trailer docked for the first 45 minutes.
    for (let i = 0; i < 30; i++) s.scheduler.tick();
    expect(val(s, "trailer_present")).toBe(1);
    expect(val(s, "dock_light_on")).toBe(1);
    for (let i = 0; i < 60; i++) s.scheduler.tick();
    expect(val(s, "trailer_present")).toBe(0);
    expect(val(s, "dock_light_pct")).toBeLessThan(25);
    expect(val(s, "dock_light_on")).toBe(0);
  });
});

describe("Dock counter: case count", () => {
  test("every case in is either loaded onto a trailer or staged: the balance is exact", async () => {
    const s = await createStack();
    s.scheduler.tick();
    const staged0 = val(s, "staging_cases");
    const counted0 = val(s, "cases_counted");
    let casesIn = 0;
    for (let i = 0; i < 240; i++) {
      s.scheduler.tick();
      casesIn += val(s, "cases_in_cpm");
      // Cases leave only through the door: no more than the loader rate scaled by how far it is open,
      // within the 1 % quantization of the door reading (0.4 cases a minute).
      expect(val(s, "cases_out_cpm")).toBeLessThanOrEqual(
        (val(s, "door_position_pct") / 100) * 40 + 0.4,
      );
    }
    const loaded = val(s, "cases_counted") - counted0;
    const stagedChange = val(s, "staging_cases") - staged0;
    expect(Math.abs(casesIn - loaded - stagedChange)).toBeLessThan(0.01 * casesIn);
    expect(loaded).toBeGreaterThan(0);
  });

  test("the scanner reads about 98.5 % of cases on the first pass and counts the rest as no-reads", async () => {
    const s = await createStack();
    s.scheduler.tick();
    const counted0 = val(s, "cases_counted");
    const noRead0 = val(s, "no_read_count");
    const reads: number[] = [];
    for (let i = 0; i < 240; i++) {
      s.scheduler.tick();
      reads.push(val(s, "scan_read_rate_pu"));
    }
    const loaded = val(s, "cases_counted") - counted0;
    const noReads = val(s, "no_read_count") - noRead0;
    expect(mean(reads)).toBeGreaterThan(0.98);
    expect(mean(reads)).toBeLessThan(0.99);
    expect(noReads / loaded).toBeGreaterThan(0.008);
    expect(noReads / loaded).toBeLessThan(0.02);
  });

  test("a configured read rate of 0.7 is the rate the scanner reads, not the old 0.95 floor", async () => {
    const s = await createStack(false, MINUTE, { read_rate_pu: 0.7 });
    s.scheduler.tick();
    const reads: number[] = [];
    for (let i = 0; i < 240; i++) {
      s.scheduler.tick();
      reads.push(val(s, "scan_read_rate_pu"));
    }
    expect(mean(reads)).toBeGreaterThan(0.69);
    expect(mean(reads)).toBeLessThan(0.71);
    expect(Math.max(...reads) - Math.min(...reads)).toBeLessThan(0.0101);
  });
});

describe("Dock counter: bound to the plant's shipped count", () => {
  test("counts exactly what the plant ships and nothing while it ships nothing", async () => {
    // one simulated second a tick, so the plant's count steps are visible to the counter
    const s = await createStack(true, 1);
    // cases pour in from the packer, but the plant ships none (QA holds the lot)
    for (let i = 0; i < 1800; i++) {
      s.scheduler.tick();
      expect(val(s, "cases_out_cpm")).toBe(0);
    }
    expect(val(s, "cases_counted")).toBe(0);
    expect(val(s, "staging_cases")).toBeGreaterThan(100);

    // the plant ships 30 cases a minute for ten minutes
    const counted0 = val(s, "cases_counted");
    const rates: number[] = [];
    for (let minute = 0; minute < 10; minute++) {
      for (let second = 0; second < 60; second++) {
        const shipped = minute * 30 + Math.floor((second * 30) / 60) + 1;
        s.runtime.setMemberValue("packer-001", "shipped", shipped);
        s.scheduler.tick();
        if (minute >= 5) rates.push(val(s, "cases_out_cpm"));
      }
    }
    expect(mean(rates)).toBeGreaterThan(27);
    expect(mean(rates)).toBeLessThan(33);
    // the photo-eye counts each case the plant shipped, to the case: no smoothed tail, no lag
    expect(val(s, "cases_counted") - counted0).toBe(300);
    expect(val(s, "no_read_count")).toBeGreaterThan(0);
    expect(val(s, "no_read_count")).toBeLessThan(15);

    // the plant stops shipping (the trailer leaves, or QA holds): within 25 s the loader reads idle,
    // and neither count moves, however long the lag-smoothed rate would have trailed
    const noReads = val(s, "no_read_count");
    run(s, 25);
    expect(val(s, "cases_out_cpm")).toBe(0);
    expect(val(s, "load_pu")).toBe(0);
    run(s, 600);
    expect(val(s, "cases_counted") - counted0).toBe(300);
    expect(val(s, "no_read_count")).toBe(noReads);
  });

  test("counts all 13 cases the plant ships between two publications, and each case once", async () => {
    const s = await createStack(true, 1);
    run(s, 5);
    s.runtime.setMemberValue("packer-001", "shipped", 13);
    run(s, 5);
    expect(val(s, "cases_counted")).toBe(13);
    run(s, 60);
    expect(val(s, "cases_counted")).toBe(13);
  });
});

describe("Dock counter: staging follows the departures", () => {
  test("an isolated shipment takes exactly its cases out of staging, with no tail from the smoothed rate", async () => {
    const s = await createStack(true, 1);
    run(s, 30);
    const staged0 = val(s, "staging_cases");
    const arrived0 = val(s, "cases_arrived");
    s.runtime.setMemberValue("packer-001", "shipped", 13);
    run(s, 300);
    expect(val(s, "cases_counted")).toBe(13);
    const arrived = val(s, "cases_arrived") - arrived0;
    expect(arrived).toBeGreaterThan(13);
    expect(val(s, "staging_cases") - staged0).toBeCloseTo(arrived - 13, 6);
  });
});

describe("Dock counter: staging bound to the plant's queue", () => {
  test("staging reads the queue: a rejected lot leaves it with no case counted out the door", async () => {
    const s = await createStack(true, 1, {}, true);
    run(s, 5);
    expect(val(s, "staging_cases")).toBe(500);
    s.runtime.setMemberValue("packer-001", "queue", 120000);
    run(s, 5);
    expect(val(s, "staging_cases")).toBe(120000);
    s.runtime.setMemberValue("packer-001", "queue", 263);
    run(s, 120);
    expect(val(s, "staging_cases")).toBe(263);
    expect(val(s, "cases_counted")).toBe(0);
    s.runtime.setMemberValue("packer-001", "queue", 250);
    s.runtime.setMemberValue("packer-001", "shipped", 13);
    run(s, 120);
    expect(val(s, "staging_cases")).toBe(250);
    expect(val(s, "cases_counted")).toBe(13);
  });
});

describe("Dock counter: scanner no-read burst", () => {
  test("a burst drops the read rate to about a fifth, no-reads pile up, and the rate recovers after it clears", async () => {
    const s = await createStack();
    // First 45 simulated minutes have a trailer docked, so cases are moving.
    run(s, 20);
    expect(val(s, "cases_out_cpm")).toBeGreaterThan(30);
    const model = s.runtime.getModel("dock-counter");
    const fault = model?.faults?.find((f) => f.name === "scanner_no_read_burst");
    if (!fault) throw new Error("scanner_no_read_burst not found");
    const node = s.graph.getNode(s.id);
    if (!node) throw new Error("No node");
    expect(val(s, "scan_read_rate_pu")).toBeGreaterThan(0.95);
    const noRead0 = val(s, "no_read_count");
    const counted0 = val(s, "cases_counted");
    s.faultEngine.triggerFault(node, fault, s.bus);
    run(s, 2);
    expect(val(s, "fault_active")).toBe(1);
    expect(val(s, "scan_read_rate_pu")).toBeGreaterThan(0.15);
    expect(val(s, "scan_read_rate_pu")).toBeLessThan(0.25);
    run(s, 2);
    const noReads = val(s, "no_read_count") - noRead0;
    const loaded = val(s, "cases_counted") - counted0;
    expect(noReads / loaded).toBeGreaterThan(0.5);
    expect(loaded).toBeGreaterThan(0);

    // The burst clears itself after 300 simulated seconds (five one-minute ticks).
    run(s, 3);
    expect(val(s, "fault_active")).toBe(0);
    expect(val(s, "scan_read_rate_pu")).toBeGreaterThan(0.95);
  });
});

function run(s: Stack, ticks: number): void {
  for (let i = 0; i < ticks; i++) s.scheduler.tick();
}
