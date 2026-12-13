import { expect, test } from "bun:test";
import { EngineStateSnapshotSchema, PlantFlowSchema } from "@miravo/shared";
import { validateFlow } from "./plant-flow-build.ts";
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

test("seeded stock the stage never admits is reported by validation, not only at startup", () => {
  const build = (seed: boolean) =>
    PlantFlowSchema.parse(
      flow([
        sourceStage(10, 10),
        batchStage("pa", ["pa1"], ["src"], { products: ["A"] }),
        batchStage("pb", ["pb1"], ["src"], {
          products: ["B"],
          buffer: { capacity: 100, ...(seed ? { seed: { lots: 1, units_per_lot: 10 } } : {}) },
        }),
      ]),
    );
  expect(() => validateFlow(build(false))).not.toThrow();
  expect(() => validateFlow(build(true))).toThrow(/'pb' is seeded but admits no scheduled product/);
});

test("a buffer capacity past the safe integer range publishes a state the snapshot schema accepts", () => {
  const rig = flowRig([
    flow([
      sourceStage(10, 1),
      batchStage("mix", ["mix1"], ["src"], { buffer: { capacity: 1e16 }, take: 1, emit: 1 }),
    ]),
  ]);
  rig.runTo(60, 1);
  const buffers = rig.engine.runtime.lines.summary().flatMap((line) => line.buffers);
  expect(buffers.map((b) => b.capacity)).toEqual([Number.MAX_SAFE_INTEGER]);
  expect(() => EngineStateSnapshotSchema.parse(rig.engine.getState())).not.toThrow();
});

test("seeding thousands of lots past long campaigns the stage does not admit stays fast", () => {
  const started = performance.now();
  const rig = flowRig([
    flow(
      [
        sourceStage(60, 10),
        batchStage("pa", ["pa1"], ["src"], { products: ["A", "C"] }),
        batchStage("pb", ["pb1"], ["src"], {
          products: ["B"],
          buffer: { capacity: 100_000, seed: { lots: 10_000, units_per_lot: 1 } },
        }),
      ],
      {
        products: [
          { code: "A", id: 1, name: "Alpha", lot_prefix: "AL" },
          { code: "B", id: 2, name: "Beta", lot_prefix: "BE" },
          { code: "C", id: 3, name: "Gamma", lot_prefix: "GA" },
        ],
        schedule: [
          { product: "A", lots: 10_000 },
          { product: "C", lots: 10_000 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  expect(performance.now() - started).toBeLessThan(1000);
  const seeded = rig.engine.runtime.lines.flowLots("plant").filter((l) => l.product === "B");
  expect(seeded.length).toBe(10_000);
});

test("seeding 10,000 lots through a 1,000-entry schedule the stage mostly skips stays under 2 s", () => {
  const started = performance.now();
  const rig = flowRig([
    flow(
      [
        sourceStage(60, 10),
        batchStage("pa", ["pa1"], ["src"], { products: ["A"] }),
        batchStage("pb", ["pb1"], ["src"], {
          products: ["B"],
          buffer: { capacity: 100_000, seed: { lots: 10_000, units_per_lot: 1 } },
        }),
      ],
      {
        schedule: [
          ...Array.from({ length: 1000 }, () => ({ product: "A", lots: 1 })),
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  expect(performance.now() - started).toBeLessThan(2000);
  const seeded = rig.engine.runtime.lines.flowLots("plant").filter((l) => l.product === "B");
  expect(seeded.length).toBe(10_000);
});

test("a clean is owed only for a lot the station worked: a lot that expired during the clean charges nothing", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(10, 10),
        batchStage("mix", ["m1"], ["src"], { buffer: { capacity: 100, expiry_s: 30 } }),
      ],
      {
        products: [
          { code: "A", id: 1, name: "Alpha", lot_prefix: "AL" },
          { code: "B", id: 2, name: "Beta", lot_prefix: "BE" },
          { code: "C", id: 3, name: "Gamma", lot_prefix: "GA" },
        ],
        schedule: [
          { product: "A", lots: 1, clean_min: 10 },
          { product: "B", lots: 1, clean_min: 10 },
          { product: "C", lots: 1, clean_min: 5 },
        ],
      },
    ),
  ]);
  const blocks: number[] = [];
  let open = false;
  rig.runTo(1500, 10, () => {
    const cleaning =
      rig.value("m1", "state_label") === "down_planned" &&
      rig.value("m1", "stop_reason") === "sanitation";
    if (cleaning)
      blocks[open ? blocks.length - 1 : blocks.length] = (open ? (blocks.at(-1) ?? 0) : 0) + 10;
    open = cleaning;
  });
  const lots = rig.engine.runtime.lines.flowLots("plant");
  expect(lots.find((l) => l.product === "B")?.stages.get("mix")?.expired).toBe(10);
  expect(blocks).toEqual([600]);
});

const siblings = () =>
  flowRig([
    flow([
      sourceStage(10, 3),
      rate("ra", ["ra1"], ["src"], { take: 2, emit: 1, rate_per_min: 12, buffer: { capacity: 3 } }),
      rate("rb", ["rb1"], ["src"], { take: 2, emit: 1, rate_per_min: 12, buffer: { capacity: 3 } }),
      batchStage("mix", ["mix1"], ["ra", "rb"], { take: 1, emit: 1, cycle_s: 1 }),
      batchStage("lab", ["lab1"], ["mix"], {
        take: 1,
        emit: 1,
        cycle_s: 5,
        release: { after_stage: "mix", tests: 1, fail_rate: 0, review_s: 10 },
      }),
    ]),
  ]);

test("a stopped sibling rate stage pins only the lot it holds: the other lots reach QA and the pinned lot finishes exactly on restart", () => {
  const rig = siblings();
  rig.runTo(15, 0.5);
  rig.engine.runtime.triggerFault("ra1", "stop");
  rig.runTo(200, 0.5);
  const lots = () => rig.engine.runtime.lines.flowLots("plant");
  const bySeq = (seq: number) => lots().find((l) => l.seq === seq);
  expect(bySeq(1)?.busy).toBe(true);
  expect(bySeq(1)?.qa.get("lab")).toBeUndefined();
  for (const seq of [2, 3, 4]) {
    expect(bySeq(seq)?.qa.get("lab")).toBe("released");
    const made =
      (bySeq(seq)?.stages.get("ra")?.made ?? 0) + (bySeq(seq)?.stages.get("rb")?.made ?? 0);
    expect(made).toBe(Math.round(3 * 0.5));
  }
  rig.engine.runtime.clearFault("ra1", "stop");
  rig.runTo(300, 0.5);
  const first = bySeq(1);
  expect(first?.stages.get("ra")?.made).toBe(2);
  expect(first?.stages.get("mix")?.received).toBe(2);
  expect(first?.qa.get("lab")).toBe("released");
  expect(first?.busy).toBe(false);
});
