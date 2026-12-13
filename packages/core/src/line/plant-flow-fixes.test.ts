import { expect, test } from "bun:test";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const src = (extra: Record<string, unknown> = {}) => ({
  id: "src",
  mode: "batch",
  stations: ["src1"],
  cycle_s: 10,
  cycle_cv: 0,
  emit: 12,
  unit: "kg",
  ...extra,
});
const stage = (id: string, from: string, extra: Record<string, unknown> = {}) => ({
  id,
  mode: "batch",
  stations: [`${id}1`],
  from: [from],
  buffer: { capacity: 100 },
  cycle_s: 5,
  cycle_cv: 0,
  take: 10,
  emit: 10,
  unit: "kg",
  ...extra,
});

function cycles(seed: () => ReturnType<typeof flowRig>): number[] {
  const rig = seed();
  const seen: number[] = [];
  let last = 0;
  rig.runTo(25_000, 1, () => {
    const actual = Number(rig.value("src1", "actual_cycle_time"));
    if (actual !== last) seen.push(actual);
    last = actual;
  });
  return seen;
}

test("cycle_cv stretches cycles: never faster than cycle_s, mean cycle_s x (1 + cv x sqrt(2/pi)), deterministic", () => {
  const make = () =>
    flowRig([
      flow([
        src({ cycle_s: 100, cycle_cv: 0.2, emit: 1 }),
        stage("sink", "src", { buffer: { capacity: 1e9 }, take: 1, emit: 1, cycle_s: 1 }),
      ]),
    ]);
  const seen = cycles(make);
  expect(seen.length).toBeGreaterThan(150);
  expect(Math.min(...seen)).toBeGreaterThanOrEqual(100 - 1e-6);
  expect(Math.max(...seen)).toBeGreaterThan(110);
  const mean = seen.reduce((a, b) => a + b, 0) / seen.length;
  expect(mean).toBeGreaterThan(100 * (1 + 0.2 * Math.sqrt(2 / Math.PI)) - 5);
  expect(mean).toBeLessThan(100 * (1 + 0.2 * Math.sqrt(2 / Math.PI)) + 5);
  expect(cycles(make)).toEqual(seen);
});

test("a buffer sized exactly to one cycle never deadlocks on a short head run", () => {
  const rig = flowRig([
    flow([
      src(),
      stage("chunk", "src", { take: 4, emit: 4 }),
      stage("eat", "chunk", { buffer: { capacity: 10 } }),
    ]),
  ]);
  rig.runTo(600, 5);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  expect(lots.length).toBeGreaterThan(8);
  for (const lot of lots.slice(0, 5)) {
    expect(lot.stages.get("chunk")?.made).toBe(12);
    expect(lot.stages.get("eat")?.received).toBe(12);
    expect(lot.stages.get("eat")?.made).toBe(12);
  }
});

test("a lot larger than the release buffer still reaches its tests", () => {
  const rig = flowRig([
    flow([
      src({ emit: 20 }),
      stage("chunk", "src", { take: 5, emit: 5 }),
      stage("lab", "chunk", {
        buffer: { capacity: 10 },
        release: { after_stage: "chunk", tests: 2, fail_rate: 0, review_s: 20 },
      }),
    ]),
  ]);
  rig.runTo(300, 5);
  const lot = rig.engine.runtime.lines.flowLots("plant")[0];
  expect(lot?.qa.get("lab")).toBe("released");
  expect(lot?.stages.get("lab")?.made).toBe(20);
});

test("seeded lots do not advance the schedule and only take products their stage admits", () => {
  const rig = flowRig([
    flow(
      [
        src(),
        stage("early", "src", {
          products: ["A"],
          buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 10 } },
        }),
        stage("late", "src", {
          products: ["B"],
          buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 10 } },
        }),
      ],
      {
        schedule: [
          { product: "A", lots: 1 },
          { product: "B", lots: 1 },
        ],
      },
    ),
  ]);
  for (const id of ["early1", "late1"]) rig.engine.runtime.triggerFault(id, "stop");
  rig.runTo(5, 1);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  const product = (seq: number) => lots.find((l) => l.seq === seq)?.product;
  expect([1, 2, 3, 4].map(product)).toEqual(["B", "B", "A", "A"]);
  expect(rig.value("src1", "lot_id")).toBe("AL-000005");
  const unreachable = flow(
    [
      src(),
      stage("late", "src", {
        products: ["B"],
        buffer: { capacity: 100, seed: { lots: 1, units_per_lot: 10 } },
      }),
    ],
    { schedule: [{ product: "A", lots: 1 }] },
  );
  expect(() => flowRig([unreachable])).toThrow(/no stage after 'src' accepts product 'A'/);
});

test("a hold whose head lot is unreleased reports starved with qa_hold", () => {
  const rig = flowRig([
    flow([
      src({ emit: 10 }),
      {
        id: "room",
        mode: "hold",
        stations: ["room1"],
        from: ["src"],
        buffer: { capacity: 50 },
        dwell_s: 50,
        capacity: 50,
        unit: "kg",
        release: { after_stage: "src", tests: 1, fail_rate: 0, review_s: 100 },
      },
    ]),
  ]);
  rig.runTo(60, 1);
  expect(rig.value("room1", "state_label")).toBe("starved");
  expect(rig.value("room1", "stop_reason")).toBe("qa_hold");
  expect(rig.value("room1", "qa_status")).toBe("pending");
  rig.runTo(115, 1);
  expect(rig.value("room1", "state_label")).toBe("running");
  expect(rig.value("room1", "qa_status")).toBe("pending");
});

test("buffer levels in the line summary are whole units while a rate stage drains a run", () => {
  const rig = flowRig([
    flow([
      src({ cycle_s: 10, emit: 10 }),
      {
        id: "cut",
        mode: "rate",
        stations: ["cut1"],
        from: ["src"],
        buffer: { capacity: 20 },
        rate_per_min: 7,
        take: 1,
        emit: 3,
        unit: "patch",
      },
    ]),
  ]);
  const levels = new Set<number>();
  rig.runTo(600, 7, () => {
    const buffers = rig.engine.runtime.lines.summary()[0]?.buffers ?? [];
    for (const b of buffers) levels.add(b.level);
  });
  expect(levels.size).toBeGreaterThan(2);
  for (const level of levels) expect(Number.isInteger(level)).toBe(true);
});
