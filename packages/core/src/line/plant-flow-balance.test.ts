import { expect, test } from "bun:test";
import { flow, flowRig } from "./plant-flow-fixture.ts";

const H = 3600;

function packaging(scrap: number) {
  return flow(
    [
      {
        id: "src",
        mode: "batch",
        stations: ["src1"],
        cycle_s: 60,
        cycle_cv: 0,
        emit: 25,
        unit: "kg",
      },
      {
        id: "mill",
        mode: "batch",
        stations: ["mill1"],
        from: ["src"],
        buffer: { capacity: 100, seed: { lots: 2, units_per_lot: 20 } },
        cycle_s: 40,
        cycle_cv: 0,
        take: 10,
        emit: 3,
        scrap_rate: scrap,
        unit: "bag",
      },
      {
        id: "dry",
        mode: "hold",
        stations: ["dry1"],
        from: ["mill"],
        buffer: { capacity: 30 },
        dwell_s: 600,
        capacity: 30,
        unit: "bag",
        seed: { lots: 2, units_per_lot: 6 },
      },
      {
        id: "box",
        mode: "batch",
        stations: ["box1"],
        from: ["dry"],
        buffer: { capacity: 30, seed: { lots: 1, units_per_lot: 10 } },
        cycle_s: 20,
        cycle_cv: 0,
        take: 4,
        emit: 1,
        scrap_rate: scrap,
        unit: "box",
      },
      {
        id: "case",
        mode: "batch",
        stations: ["case1"],
        from: ["box"],
        buffer: { capacity: 20 },
        cycle_s: 30,
        cycle_cv: 0,
        take: 3,
        emit: 1,
        unit: "case",
      },
    ],
    { schedule: [{ product: "A", lots: 1 }] },
  );
}

const packs = (taken: number, take: number, emit: number): number => {
  const rest = taken % take;
  return (
    Math.floor(taken / take) * emit + (rest > 1e-9 ? Math.ceil((emit * rest) / take - 1e-9) : 0)
  );
};

function drained(scrap: number) {
  const rig = flowRig([packaging(scrap)]);
  rig.runTo(2 * H);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(5 * H);
  const lots = rig.engine.runtime.lines.flowLots("plant");
  const frozen = lots.filter((l) => l.busy);
  return { rig, lots: lots.filter((l) => !l.busy), frozen };
}

test("per-lot unit balance is exact at every stage, seeded stock and partial packs included", () => {
  const { lots, frozen } = drained(0.15);
  expect(lots.length).toBeGreaterThan(30);
  expect(frozen).toHaveLength(1);
  const chain = ["src", "mill", "dry", "box", "case"];
  const take = new Map([
    ["mill", 10],
    ["dry", 1],
    ["box", 4],
    ["case", 3],
  ]);
  const emit = new Map([
    ["mill", 3],
    ["dry", 1],
    ["box", 1],
    ["case", 1],
  ]);
  for (const lot of lots) {
    for (const [i, id] of chain.entries()) {
      const s = lot.stages.get(id);
      if (!s) continue;
      if (i > 0) {
        expect(s.received + s.seeded).toBe(s.taken + s.expired + s.rejected + s.buffered);
        expect(s.buffered).toBe(0);
        expect(s.held).toBe(0);
        const up = lot.stages.get(chain[i - 1] ?? "");
        expect(s.received).toBe(up?.made ?? 0);
        if (id !== "dry")
          expect(s.made + s.scrapCycle).toBe(packs(s.taken, take.get(id) ?? 1, emit.get(id) ?? 1));
        else expect(s.made).toBe(s.taken);
      } else if (lot.seq > 5) expect(s.made + s.scrapCycle).toBe(lot.created);
    }
  }
  const seeded = lots.filter((l) => l.seq <= 5);
  expect(seeded).toHaveLength(5);
  expect(seeded.map((l) => l.created)).toEqual([10, 6, 6, 20, 20]);
});

test("without scrap a 25 kg lot makes 8 bags, 2 boxes and one partial case", () => {
  const { lots } = drained(0);
  const lot = lots.find((l) => l.seq === 6);
  expect(lot?.created).toBe(25);
  expect(lot?.stages.get("mill")?.made).toBe(3 + 3 + 2);
  expect(lot?.stages.get("box")?.made).toBe(2);
  expect(lot?.stages.get("case")?.made).toBe(1);
  const seededBoxes = lots.find((l) => l.seq === 1);
  expect(seededBoxes?.stages.get("box")?.made).toBe(3);
  expect(seededBoxes?.stages.get("case")?.made).toBe(1);
});

test("a blocked rate station keeps its output exact and settles the lot remainder itself", () => {
  const rig = flowRig([
    flow([
      {
        id: "src",
        mode: "batch",
        stations: ["src1"],
        cycle_s: 30,
        cycle_cv: 0,
        emit: 7,
        unit: "roll",
      },
      {
        id: "cut",
        mode: "rate",
        stations: ["cut1"],
        from: ["src"],
        buffer: { capacity: 30 },
        rate_per_min: 90,
        take: 1,
        emit: 4,
        scrap_rate: 0.1,
        unit: "patch",
      },
      {
        id: "pack",
        mode: "batch",
        stations: ["pack1"],
        from: ["cut"],
        buffer: { capacity: 12 },
        cycle_s: 20,
        cycle_cv: 0,
        take: 6,
        emit: 1,
        unit: "pouch",
      },
    ]),
  ]);
  rig.runTo(600, 5);
  expect(["blocked", "running"]).toContain(String(rig.value("cut1", "state_label")));
  expect(rig.engine.runtime.lines.summary()[0]?.buffers[1]?.level).toBeGreaterThan(0);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(40_000, 20);
  const lots = rig.engine.runtime.lines.flowLots("plant").filter((l) => !l.busy);
  expect(lots.length).toBeGreaterThanOrEqual(5);
  for (const lot of lots) {
    const cut = lot.stages.get("cut");
    const pack = lot.stages.get("pack");
    expect(cut?.taken).toBeCloseTo(7, 6);
    expect((cut?.made ?? 0) + (cut?.scrapCycle ?? 0)).toBe(28);
    expect(pack?.received).toBe(cut?.made);
    expect(pack?.buffered).toBe(0);
    expect(pack?.made).toBe(packs(pack?.taken ?? 0, 6, 1));
  }
});
