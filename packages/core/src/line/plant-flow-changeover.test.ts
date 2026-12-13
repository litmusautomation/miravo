import { expect, test } from "bun:test";
import {
  batchStage,
  type FlowRig,
  flow,
  flowRig,
  record,
  sourceStage,
} from "./plant-flow-fixture.ts";

interface Row {
  readonly t: number;
  readonly v: Record<string, { lot: string; cleaning: boolean }>;
}

const read = (rig: FlowRig, id: string) => ({
  lot: String(rig.value(id, "lot_id")),
  cleaning:
    rig.value(id, "state_label") === "down_planned" &&
    rig.value(id, "stop_reason") === "sanitation",
});

const firstAt = (rows: Row[], id: string, lot: string) =>
  rows.find((r) => r.v[id]?.lot === lot)?.t ?? Number.NaN;
const lastAt = (rows: Row[], id: string, lot: string) =>
  [...rows].reverse().find((r) => r.v[id]?.lot === lot)?.t ?? Number.NaN;

/** Contiguous runs of sanitation samples as [first, last] times. */
function cleans(rows: Row[], id: string): [number, number][] {
  const out: [number, number][] = [];
  let open: [number, number] | undefined;
  for (const row of rows) {
    if (row.v[id]?.cleaning) {
      if (open) open[1] = row.t;
      else {
        open = [row.t, row.t];
        out.push(open);
      }
    } else open = undefined;
  }
  return out;
}

const alternating = [
  { product: "A", lots: 1, clean_min: 5 },
  { product: "B", lots: 1, clean_min: 5 },
];

const schedule = [
  { product: "A", lots: 2, clean_min: 5 },
  { product: "B", lots: 1, clean_min: 10 },
];

test("the source cleans before it opens a new product, including at the wrap", () => {
  const rig = flowRig([
    flow([sourceStage(100), batchStage("mid", ["mid1"], ["src"], { cycle_s: 50 })], { schedule }),
  ]);
  const rows = record(rig, 1500, 1, () => ({ src: read(rig, "src1"), mid: read(rig, "mid1") }));
  const [afterA, afterB] = cleans(rows, "src");
  expect(afterA?.[0]).toBeGreaterThan(lastAt(rows, "src", "AL-000002") - 1);
  expect((afterA?.[1] ?? 0) - (afterA?.[0] ?? 0) + 1).toBeGreaterThanOrEqual(299);
  expect(firstAt(rows, "src", "BE-000003")).toBeGreaterThan(afterA?.[1] ?? Infinity);
  expect((afterB?.[1] ?? 0) - (afterB?.[0] ?? 0) + 1).toBeGreaterThanOrEqual(599);
  expect(firstAt(rows, "src", "AL-000004")).toBeGreaterThan(afterB?.[1] ?? Infinity);
});

test("a station cleans after the old product's last lot and before the new product's first", () => {
  const rig = flowRig([
    flow([sourceStage(100), batchStage("mid", ["mid1"], ["src"], { cycle_s: 50 })], { schedule }),
  ]);
  const rows = record(rig, 2500, 1, () => ({ mid: read(rig, "mid1") }));
  const [first] = cleans(rows, "mid");
  expect(first?.[0]).toBeGreaterThanOrEqual(lastAt(rows, "mid", "AL-000002"));
  expect((first?.[1] ?? 0) - (first?.[0] ?? 0) + 1).toBeGreaterThanOrEqual(299);
  expect(firstAt(rows, "mid", "BE-000003")).toBeGreaterThan(first?.[1] ?? Infinity);
  const second = cleans(rows, "mid")[1];
  expect(second?.[0]).toBeGreaterThanOrEqual(lastAt(rows, "mid", "BE-000003"));
  expect(firstAt(rows, "mid", "AL-000004")).toBeGreaterThan(second?.[1] ?? Infinity);
});

test("a station behind a hold cleans only once the old lot has left the room", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100),
        {
          id: "cure",
          mode: "hold",
          stations: ["cure1"],
          from: ["src"],
          buffer: { capacity: 100 },
          dwell_s: 2000,
          capacity: 100,
          unit: "kg",
        },
        batchStage("pack", ["pack1"], ["cure"], { cycle_s: 50 }),
      ],
      {
        schedule: [
          { product: "A", lots: 1, clean_min: 5 },
          { product: "B", lots: 1, clean_min: 5 },
        ],
      },
    ),
  ]);
  const rows = record(rig, 3000, 5, () => ({ pack: read(rig, "pack1") }));
  const [first] = cleans(rows, "pack");
  expect(lastAt(rows, "pack", "AL-000001")).toBeGreaterThanOrEqual(2100);
  expect(first?.[0]).toBeGreaterThanOrEqual(lastAt(rows, "pack", "AL-000001"));
  expect(first?.[1]).toBeLessThanOrEqual(firstAt(rows, "pack", "BE-000002"));
  expect(firstAt(rows, "pack", "BE-000002")).toBeGreaterThanOrEqual(2500);
});

test("interleaved products at a merge clean exactly at each product change, never between equal products", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100),
        batchStage("slow", ["slow1"], ["src"], { products: ["A"], cycle_s: 300 }),
        batchStage("fast", ["fast1"], ["src"], { products: ["B"], cycle_s: 20 }),
        batchStage("pack", ["pack1"], ["slow", "fast"], { cycle_s: 50 }),
      ],
      {
        schedule: [
          { product: "A", lots: 2, clean_min: 5 },
          { product: "B", lots: 1, clean_min: 5 },
        ],
      },
    ),
  ]);
  const rows = record(rig, 6000, 1, () => ({ pack: read(rig, "pack1") }));
  const order: string[] = [];
  for (const row of rows) {
    const lot = row.v.pack?.lot;
    if (lot && lot !== order.at(-1)) order.push(lot);
  }
  expect(order.length).toBeGreaterThanOrEqual(8);
  let changes = 0;
  for (const [i, next] of order.entries()) {
    const previous = order[i - 1];
    if (!previous) continue;
    const between = rows.filter(
      (r) => r.t > lastAt(rows, "pack", previous) && r.t < firstAt(rows, "pack", next),
    );
    const differs = previous.slice(0, 2) !== next.slice(0, 2);
    if (differs) changes++;
    expect(between.filter((r) => r.v.pack?.cleaning).length >= 299).toBe(differs);
  }
  expect(changes).toBeGreaterThanOrEqual(3);
}, 30_000);

test("a loading dock and a hold room never clean on a product change", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100),
        {
          id: "room",
          mode: "hold",
          stations: ["room1"],
          from: ["src"],
          buffer: { capacity: 100 },
          dwell_s: 150,
          capacity: 100,
          unit: "kg",
        },
        {
          id: "dock",
          mode: "rate",
          stations: ["dock1"],
          from: ["room"],
          buffer: { capacity: 1000 },
          rate_per_min: 600,
          unit: "kg",
          trailer: { dock_s: 3000, swap_s: 100, door_s: 10 },
        },
      ],
      { schedule: alternating },
    ),
  ]);
  const rows = record(rig, 1500, 1, () => ({ room: read(rig, "room1"), dock: read(rig, "dock1") }));
  expect(new Set(rows.map((r) => r.v.dock?.lot)).size).toBeGreaterThanOrEqual(3);
  expect(rows.some((r) => r.v.room?.cleaning || r.v.dock?.cleaning)).toBe(false);
});
