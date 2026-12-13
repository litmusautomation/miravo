import { expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import { calendarAt } from "./calendar.ts";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const H = 3600;
const shifts: MiravoTemplate["shifts"] = {
  start: "mon 06:00",
  timezone_offset_h: 0,
  pattern: [
    { days: ["mon", "tue", "wed", "thu", "fri"], start: "06:00", end: "12:00", breaks: [] },
  ],
  changeovers: [],
};

function curing() {
  return flow([
    {
      id: "src",
      mode: "batch",
      stations: ["src1"],
      cycle_s: 1800,
      cycle_cv: 0,
      emit: 12,
      unit: "kg",
    },
    {
      id: "coat",
      mode: "batch",
      stations: ["coat1"],
      from: ["src"],
      buffer: { capacity: 48 },
      cycle_s: 3600,
      cycle_cv: 0,
      take: 12,
      emit: 4,
      unit: "roll",
    },
    {
      id: "roomB",
      mode: "hold",
      stations: ["roomB1"],
      from: ["coat"],
      buffer: { capacity: 16 },
      dwell_s: 96 * H,
      capacity: 16,
      unit: "roll",
      seed: { lots: 3, units_per_lot: 4 },
    },
    {
      id: "roomA",
      mode: "hold",
      stations: ["roomA1"],
      from: ["roomB"],
      buffer: { capacity: 16 },
      dwell_s: 48 * H,
      capacity: 16,
      unit: "roll",
      seed: { lots: 2, units_per_lot: 4 },
    },
    {
      id: "cut",
      mode: "rate",
      stations: ["cut1"],
      from: ["roomA"],
      buffer: { capacity: 16 },
      rate_per_min: 60,
      take: 1,
      emit: 6,
      unit: "patch",
    },
    {
      id: "pack",
      mode: "batch",
      stations: ["pack1"],
      from: ["cut"],
      buffer: { capacity: 12 },
      cycle_s: 5,
      cycle_cv: 0,
      take: 6,
      emit: 1,
      unit: "pouch",
    },
  ]);
}

test("through eight scheduler days no lot leaves a room before its dwell, FIFO, ids intact", () => {
  const rig = flowRig([curing()], { shifts, multiplier: 1000 });
  rig.ticks(692);
  expect(rig.simTime()).toBeGreaterThanOrEqual(8 * 24 * H);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  const stage = (lot: (typeof lots)[number], id: string) => lot.stages.get(id);
  const sourceLots = lots.filter((l) => l.seq > 5);
  let leftB = 0;
  let leftA = 0;
  for (const lot of sourceLots) {
    const coated = stage(lot, "coat")?.firstOut;
    const b = stage(lot, "roomB")?.firstOut;
    const a = stage(lot, "roomA")?.firstOut;
    if (b !== undefined) {
      leftB++;
      expect(b).toBeGreaterThanOrEqual((coated ?? Infinity) + 96 * H - 1e-6);
      expect(stage(lot, "roomB")?.firstIn).toBeGreaterThanOrEqual(coated ?? Infinity);
    }
    if (a !== undefined) {
      leftA++;
      expect(a).toBeGreaterThanOrEqual((b ?? Infinity) + 48 * H - 1e-6);
    }
    const cut = stage(lot, "cut")?.firstIn;
    if (cut !== undefined) expect(cut).toBeGreaterThanOrEqual(a ?? Infinity);
  }
  expect(leftB).toBeGreaterThanOrEqual(3);
  expect(leftA).toBeGreaterThanOrEqual(1);
  const exits = lots.map((l) => stage(l, "roomB")?.firstOut).filter((t) => t !== undefined);
  expect(exits).toEqual([...exits].sort((x, y) => (x ?? 0) - (y ?? 0)));
  const reachedPack = lots.filter((l) => l.seq > 5 && stage(l, "pack")?.received);
  expect(reachedPack.length).toBeGreaterThan(0);
  expect(lots.filter((l) => l.seq <= 5 && stage(l, "pack")?.received).length).toBe(5);
  for (const lot of reachedPack)
    for (const id of ["roomB", "roomA", "cut"]) expect(stage(lot, id)?.made).toBeGreaterThan(0);
}, 30_000);

test("seeded lots leave staggered from t=0 and holds keep releasing off shift", () => {
  const rig = flowRig([curing()], { shifts });
  rig.runTo(24 * H + 30);
  const seeded = (seq: number) =>
    rig.engine.runtime.lines.flowLots("plant").find((l) => l.seq === seq);
  expect(seeded(1)?.stages.get("roomA")?.firstOut).toBeCloseTo(24 * H, 6);
  expect(seeded(3)?.stages.get("roomB")?.firstOut).toBeUndefined();
  rig.runTo(32 * H + 30);
  expect(seeded(3)?.stages.get("roomB")?.firstOut).toBeCloseTo(32 * H, 6);
  expect(calendarAt(shifts, 32 * H).scheduled).toBe(false);
  expect(rig.value("src1", "state_label")).toBe("off_shift");
  expect(rig.value("roomB1", "state_label")).toBe("running");
  expect(Number(rig.value("roomB1", "lots_held"))).toBeGreaterThan(0);
  rig.runTo(64 * H + 30);
  expect(seeded(4)?.stages.get("roomB")?.firstOut).toBeCloseTo(64 * H, 6);
  expect(seeded(2)?.stages.get("roomA")?.firstOut).toBeCloseTo(48 * H, 6);
  expect(seeded(5)?.stages.get("roomB")?.firstOut).toBeUndefined();
});

test("hold members describe the oldest lot in the room", () => {
  const rig = flowRig([curing()]);
  rig.runTo(60);
  expect(rig.value("roomB1", "lots_held")).toBe(3);
  expect(rig.value("roomB1", "units_held")).toBe(12);
  expect(rig.value("roomB1", "lot_id")).toBe("AL-000003");
  expect(rig.value("roomB1", "oldest_lot_age_h")).toBeCloseTo(64 + 60 / H, 6);
  expect(rig.value("roomB1", "next_release_h")).toBeCloseTo(32 - 60 / H, 6);
  expect(rig.value("roomA1", "next_release_h")).toBeCloseTo(24 - 60 / H, 6);
});
