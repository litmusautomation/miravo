import { expect, test } from "bun:test";
import { EngineStateSnapshotSchema } from "@miravo/shared";
import { batchStage, flow, flowRig, sourceStage } from "./plant-flow-fixture.ts";

const rate = (
  id: string,
  stations: string[],
  from: string[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  mode: "rate",
  stations,
  from,
  buffer: { capacity: 1000 },
  rate_per_min: 60,
  take: 1,
  emit: 1,
  unit: "pcs",
  ...extra,
});

test("a stopped sibling rate stage pins only the lot it holds", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(10, 100),
        rate("ra", ["p1"], ["src"], { buffer: { capacity: 100 } }),
        rate("rb", ["p2"], ["src"], { buffer: { capacity: 100 } }),
      ],
      { schedule: [{ product: "A", lots: 3 }] },
    ),
  ]);
  rig.runTo(30, 1);
  rig.engine.runtime.triggerFault("p2", "stop");
  rig.runTo(2000, 5);
  const made = (seq: number) => {
    const lot = rig.engine.runtime.lines.flowLots("plant").find((l) => l.seq === seq);
    return (lot?.stages.get("ra")?.made ?? 0) + (lot?.stages.get("rb")?.made ?? 0);
  };
  expect(made(1)).toBe(100);
  expect(made(2)).toBe(10);
  expect(made(3)).toBe(100);
  rig.engine.runtime.clearFault("p2", "stop");
  rig.runTo(2500, 5);
  expect(made(2)).toBe(100);
});

test("a rate stage yields to a queued lot while its own lot's next chunk is held up behind it", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100, 30),
        batchStage("slow", ["slow1"], ["src"], { products: ["A"], cycle_s: 100 }),
        batchStage("fast", ["fast1"], ["src"], { products: ["B"], cycle_s: 20 }),
        batchStage("pack", ["pack1"], ["slow", "fast"], { cycle_s: 5 }),
        rate("sink", ["k1"], ["pack"], { buffer: { capacity: 10 }, rate_per_min: 60 }),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  rig.runTo(205, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(1500, 1);
  const sink = (seq: number) =>
    rig.engine.runtime.lines
      .flowLots("plant")
      .find((l) => l.seq === seq)
      ?.stages.get("sink");
  expect(sink(1)?.made).toBe(30);
  expect(sink(2)?.made).toBe(30);
});

test("an early flush of a lot with a later run stays exact: output is round(input x ratio) per lot", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100, 35),
        batchStage("slow", ["slow1"], ["src"], {
          products: ["A"],
          cycle_s: 100,
          take: 35,
          emit: 35,
        }),
        batchStage("fast", ["fast1"], ["src"], {
          products: ["B"],
          cycle_s: 20,
          take: 35,
          emit: 35,
        }),
        batchStage("pack", ["pack1"], ["slow", "fast"], { cycle_s: 5, take: 7, emit: 7 }),
        rate("sink", ["k1"], ["pack"], { take: 3, emit: 1, rate_per_min: 600 }),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  rig.runTo(205, 1);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(1500, 1);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  for (const seq of [1, 2]) {
    const sink = lots.find((l) => l.seq === seq)?.stages.get("sink");
    expect(sink?.received).toBe(35);
    expect(sink?.made).toBe(Math.round(35 / 3));
  }
});

test("batch output that outlives its pot life while the machine is stopped frees the machine at once", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(10, 10),
        batchStage("mix", ["mix1"], ["src"], { cycle_s: 10 }),
        batchStage("coat", ["coat1"], ["mix"], {
          cycle_s: 10,
          buffer: { capacity: 10, expiry_s: 100 },
        }),
      ],
      { schedule: [{ product: "A", lots: 5 }] },
    ),
  ]);
  rig.engine.runtime.triggerFault("coat1", "stop");
  rig.runTo(60, 1);
  expect(rig.value("mix1", "state_label")).toBe("blocked");
  rig.engine.runtime.triggerFault("mix1", "stop");
  rig.runTo(300, 1);
  expect(Number(rig.value("coat1", "scrap_count"))).toBeGreaterThan(0);
  expect(rig.value("mix1", "lot_id")).toBe("");
  expect(rig.value("mix1", "cycle_progress")).toBe(0);
});

test("fractional buffer capacities and levels publish as whole numbers the state snapshot accepts", () => {
  const rig = flowRig([
    flow([
      sourceStage(10, 1),
      batchStage("mix", ["mix1"], ["src"], { take: 0.5, emit: 0.5, buffer: { capacity: 0.6 } }),
      batchStage("fill", ["fill1"], ["mix"], { take: 1, emit: 1, buffer: { capacity: 2.5 } }),
    ]),
  ]);
  rig.runTo(120, 1);
  const buffers = rig.engine.runtime.lines.summary().flatMap((line) => line.buffers);
  expect(buffers.map((b) => b.capacity)).toEqual([1, 3]);
  expect(() => EngineStateSnapshotSchema.parse(rig.engine.getState())).not.toThrow();
});

test("a flow loaded late publishes its hold at the load time and starts the room running", () => {
  const rig = flowRig(
    [
      flow([
        sourceStage(10, 10),
        {
          id: "room",
          mode: "hold",
          stations: ["room1"],
          from: ["src"],
          buffer: { capacity: 100 },
          dwell_s: 36_000,
          capacity: 100,
          unit: "kg",
          seed: { lots: 4, units_per_lot: 10 },
        },
      ]),
    ],
    { startAt: 7200 },
  );
  const age = Number(rig.value("room1", "oldest_lot_age_h"));
  const left = Number(rig.value("room1", "next_release_h"));
  expect(age).toBe(7.5);
  expect(age + left).toBeCloseTo(10, 6);
  rig.engine.runtime.lines.initializeStation("room1");
  const delta: { memberName: string; value: unknown }[] = [];
  rig.engine.runtime.lines.step(0, rig.now(), delta as never);
  const ages = delta.filter((d) => d.memberName === "oldest_lot_age_h").map((d) => d.value);
  expect(ages).toEqual([7.5]);
  expect(rig.engine.runtime.lines.stationRuns("room1", "idle")).toBe(true);
  expect(rig.engine.runtime.lines.stationRuns("room1", "down_unplanned")).toBe(false);
  expect(rig.engine.runtime.lines.stationRuns("src1", "idle")).toBe(false);
});

test("a seed of thousands of lots boots at once and keeps every lot", () => {
  const started = performance.now();
  const rig = flowRig([
    flow(
      [
        sourceStage(60, 1),
        {
          id: "room",
          mode: "hold",
          stations: ["room1"],
          from: ["src"],
          buffer: { capacity: 100 },
          dwell_s: 36_000,
          capacity: 5000,
          unit: "kg",
          seed: { lots: 3000, units_per_lot: 1 },
        },
      ],
      { schedule: [{ product: "A", lots: 9_999 }] },
    ),
  ]);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(rig.engine.runtime.lines.flowLots("plant").length).toBeGreaterThanOrEqual(3000);
});

test("seeded stock that can reach QA without passing the stage that tests it is rejected at load", () => {
  const build = (seeded: boolean) =>
    flowRig([
      flow([
        sourceStage(10, 10),
        batchStage("pack", ["pack1"], ["src"], { products: ["A"] }),
        batchStage("bonly", ["bonly1"], ["src"], { products: ["B"] }),
        batchStage("shelf", ["shelf1"], ["bonly"], {
          products: ["A"],
          buffer: { capacity: 100, ...(seeded ? { seed: { lots: 1, units_per_lot: 10 } } : {}) },
        }),
        batchStage("dock", ["dock1"], ["pack", "shelf"], {
          buffer: { capacity: 100 },
          release: { after_stage: "pack", tests: 1, fail_rate: 0, review_s: 10 },
        }),
      ]),
    ]);
  expect(() => build(false)).not.toThrow();
  expect(() => build(true)).toThrow(
    /product 'A' reaches 'dock' without passing 'pack', so its lots would skip the lab tests/,
  );
});

test("a station that sat out a campaign owes the clean of its own last product", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(10, 10),
        batchStage("mix", ["m1", "m2"], ["src"], { cycle_s: 100, buffer: { capacity: 100 } }),
      ],
      {
        products: [
          { code: "A", id: 1, name: "Alpha", lot_prefix: "AL" },
          { code: "B", id: 2, name: "Beta", lot_prefix: "BE" },
          { code: "C", id: 3, name: "Gamma", lot_prefix: "GA" },
        ],
        schedule: [
          { product: "A", lots: 1, clean_min: 60 },
          { product: "B", lots: 1, clean_min: 15 },
          { product: "C", lots: 1, clean_min: 15 },
        ],
      },
    ),
  ]);
  const lengths: number[] = [];
  let open = false;
  rig.runTo(200, 10);
  rig.engine.runtime.triggerFault("m1", "stop");
  rig.runTo(3700, 10);
  rig.engine.runtime.clearFault("m1", "stop");
  rig.runTo(9000, 10, () => {
    const cleaning =
      rig.value("m1", "state_label") === "down_planned" &&
      rig.value("m1", "stop_reason") === "sanitation";
    if (cleaning)
      lengths[open ? lengths.length - 1 : lengths.length] = (open ? (lengths.at(-1) ?? 0) : 0) + 10;
    open = cleaning;
  });
  expect(lengths[0]).toBe(3600);
});
