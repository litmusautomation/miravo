import { expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import {
  batchStage,
  type FlowRig,
  flow,
  flowRig,
  record,
  sourceStage,
} from "./plant-flow-fixture.ts";

const H = 3600;
const lot = (rig: FlowRig, seq: number) =>
  rig.engine.runtime.lines.flowLots("plant").find((l) => l.seq === seq);
const sanitation = (rig: FlowRig, id: string) =>
  rig.value(id, "state_label") === "down_planned" && rig.value(id, "stop_reason") === "sanitation";

const alternating = [
  { product: "A", lots: 1, clean_min: 5 },
  { product: "B", lots: 1, clean_min: 5 },
];

test("seeded lots of two campaigns owe a clean between them, and the live source starts after the seeds", () => {
  const rig = flowRig([
    flow(
      [
        sourceStage(100),
        batchStage("mid", ["mid1"], ["src"], {
          cycle_s: 50,
          buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 10 } },
        }),
      ],
      { schedule: alternating },
    ),
  ]);
  const rows = record(rig, 900, 1, () => ({
    mid: String(rig.value("mid1", "lot_id")),
    clean: sanitation(rig, "mid1"),
    src: String(rig.value("src1", "lot_id")),
  }));
  const last = (id: string) => [...rows].reverse().find((r) => r.v.mid === id)?.t ?? Number.NaN;
  const first = (id: string) => rows.find((r) => r.v.mid === id)?.t ?? Number.NaN;
  expect(first("AL-000001")).toBeLessThan(2);
  const cleaning = rows.filter((r) => r.t > last("AL-000001") && r.t < first("BE-000002"));
  expect(cleaning.length).toBeGreaterThanOrEqual(299);
  expect(cleaning.every((r) => r.v.clean)).toBe(true);
  expect(rows.find((r) => r.v.src === "AL-000003")?.t).toBeLessThan(2);
});

const shifts: MiravoTemplate["shifts"] = {
  start: "mon 06:00",
  timezone_offset_h: 0,
  pattern: [
    { days: ["mon", "tue", "wed", "thu", "fri"], start: "06:00", end: "12:00", breaks: [] },
  ],
  changeovers: [],
};

test("a mix that finishes exactly at shift close is ready from then, so its pot life runs through the night", () => {
  const rig = flowRig(
    [
      flow([
        sourceStage(6 * H),
        batchStage("coat", ["coat1"], ["src"], { buffer: { capacity: 10, expiry_s: H } }),
      ]),
    ],
    { shifts },
  );
  rig.runTo(6 * H + 100, 60);
  expect(lot(rig, 1)?.stages.get("coat")?.expired).toBe(0);
  rig.runTo(7 * H + 100, 60);
  expect(rig.value("coat1", "state_label")).toBe("off_shift");
  const coat = lot(rig, 1)?.stages.get("coat");
  expect(coat?.expired).toBe(10);
  expect(rig.value("coat1", "scrap_count")).toBe(10);
  rig.runTo(26 * H, 600);
  expect(lot(rig, 1)?.stages.get("coat")?.taken).toBe(0);
  expect(lot(rig, 1)?.stages.get("coat")?.expired).toBe(10);
  expect(rig.value("coat1", "scrap_count")).toBe(10);
  expect(rig.value("coat1", "good_count")).toBe(0);
});

test("output blocked past its pot life is scrapped on time while the producer is off shift", () => {
  const short: MiravoTemplate["shifts"] = {
    ...shifts,
    pattern: [{ days: ["mon", "tue"], start: "06:00", end: "06:30", breaks: [] }],
  };
  const rig = flowRig(
    [
      flow([
        sourceStage(100),
        batchStage("coat", ["coat1"], ["src"], { buffer: { capacity: 10, expiry_s: 3000 } }),
      ]),
    ],
    { shifts: short },
  );
  rig.engine.runtime.triggerFault("coat1", "stop");
  rig.runTo(3150, 10);
  expect(lot(rig, 2)?.stages.get("coat")?.expired).toBe(0);
  rig.runTo(3250, 10);
  expect(rig.value("src1", "state_label")).toBe("off_shift");
  expect(lot(rig, 1)?.stages.get("coat")?.expired).toBe(10);
  expect(lot(rig, 2)?.stages.get("coat")?.expired).toBe(10);
  expect(rig.value("coat1", "scrap_count")).toBe(20);
  expect(lot(rig, 2)?.stages.get("coat")?.buffered).toBe(0);
});

test("a controlled hold must come before the stage that starts the lab tests", () => {
  const build = (after: string) =>
    flowRig([
      flow([
        sourceStage(100),
        {
          id: "room",
          mode: "hold",
          stations: ["room1"],
          from: ["src"],
          buffer: { capacity: 1000 },
          dwell_s: 3000,
          capacity: 1000,
          unit: "kg",
          control: { faults: ["slow"], max_excursion_s: 100 },
        },
        batchStage("pack", ["pack1"], ["room"], {
          release: { after_stage: after, tests: 1, fail_rate: 0, review_s: 10 },
        }),
      ]),
    ]);
  expect(() => build("src")).toThrow(/cure-controlled hold 'room' does not come before 'src'/);
  expect(() => build("room")).not.toThrow();
});

const control = (extra: Record<string, unknown>) => () =>
  flowRig([
    flow([
      sourceStage(100),
      {
        id: "room",
        mode: "hold",
        stations: ["room1"],
        from: ["src"],
        buffer: { capacity: 100 },
        dwell_s: 500,
        capacity: 100,
        unit: "kg",
        control: extra,
      },
    ]),
  ]);

test("cure control must name a fault and an alarm the room's model defines", () => {
  expect(control({ faults: ["slow"], member: "alarm" })).not.toThrow();
  expect(control({ faults: ["slwo"] })).toThrow(/fault 'slwo'/);
  expect(control({ member: "alrm" })).toThrow(/member 'alrm'/);
  expect(control({ member: "label" })).toThrow(/member 'label', a String/);
});

test("a trailer dock is the end of the flow", () => {
  const dock = {
    id: "dock",
    mode: "rate",
    stations: ["dock1"],
    from: ["src"],
    buffer: { capacity: 100 },
    rate_per_min: 60,
    unit: "case",
    trailer: { dock_s: 600, swap_s: 400, door_s: 50 },
  };
  expect(() => flowRig([flow([sourceStage(100), dock])])).not.toThrow();
  expect(() =>
    flowRig([flow([sourceStage(100), dock, batchStage("after", ["after1"], ["dock"])])]),
  ).toThrow(/trailer/);
});

test("a station's last lot is the one it closed: zero-good lots count, an open lot does not", () => {
  const rig = flowRig([
    flow([
      { id: "src", mode: "rate", stations: ["src1"], rate_per_min: 6, emit: 30, unit: "kg" },
      batchStage("pack", ["pack1"], ["src"], { cycle_s: 20 }),
    ]),
  ]);
  const rows = record(rig, 330, 5, () => ({
    id: String(rig.value("pack1", "last_lot_id")),
    n: Number(rig.value("pack1", "last_lot_count")),
    open: String(rig.value("pack1", "lot_id")),
  }));
  expect(rows.filter((r) => r.t < 300).every((r) => r.v.id === "")).toBe(true);
  expect(rows.at(-1)?.v).toMatchObject({ id: "AL-000001", n: 30 });
});

test("a wholly scrapped lot is still the last lot", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      batchStage("pack", ["pack1"], ["src"], { cycle_s: 20, scrap_rate: 1 }),
    ]),
  ]);
  rig.runTo(150, 5);
  expect(rig.value("pack1", "last_lot_id")).toBe("AL-000001");
  expect(rig.value("pack1", "last_lot_count")).toBe(0);
  expect(rig.value("pack1", "good_count")).toBe(0);
});

test("a hold room's last lot is the lot that left it", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      {
        id: "room",
        mode: "hold",
        stations: ["room1"],
        from: ["src"],
        buffer: { capacity: 100 },
        dwell_s: 300,
        capacity: 100,
        unit: "kg",
      },
      batchStage("pack", ["pack1"], ["room"]),
    ]),
  ]);
  rig.runTo(350, 5);
  expect(rig.value("room1", "last_lot_id")).toBe("");
  rig.runTo(450, 5);
  expect(rig.value("room1", "last_lot_id")).toBe("AL-000001");
  expect(rig.value("room1", "last_lot_count")).toBe(10);
});
