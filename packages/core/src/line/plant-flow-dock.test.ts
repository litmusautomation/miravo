import { expect, test } from "bun:test";
import { batchStage, flow, flowRig, record, sourceStage } from "./plant-flow-fixture.ts";

const CYCLE = 1000;

const dockStage = (extra: Record<string, unknown> = {}, trailer: Record<string, unknown> = {}) => ({
  id: "dock",
  mode: "rate",
  stations: ["dock1"],
  from: ["src"],
  buffer: { capacity: 1_000_000, seed: { lots: 3, units_per_lot: 400 } },
  rate_per_min: 60,
  unit: "case",
  trailer: { dock_s: 600, swap_s: 400, door_s: 50, ...trailer },
  ...extra,
});

function stockRig() {
  const rig = flowRig([flow([sourceStage(100), dockStage()])]);
  rig.engine.runtime.triggerFault("src1", "stop");
  return rig;
}

test("the dock ships only while a trailer is docked and its door is open, seeded stock first", () => {
  const rig = stockRig();
  const rows = record(rig, 3000, 1, () => ({
    good: Number(rig.value("dock1", "good_count")),
    label: String(rig.value("dock1", "state_label")),
    reason: String(rig.value("dock1", "stop_reason")),
    docked: Number(rig.value("dock1", "trailer_docked")),
    open: Number(rig.value("dock1", "loading_open")),
  }));
  const at = (t: number) => rows.find((r) => r.t === t)?.v;
  expect(at(550)?.good).toBeGreaterThanOrEqual(498);
  expect(at(550)?.good).toBeLessThanOrEqual(502);
  expect(at(1049)?.good).toBe(at(560)?.good);
  expect(at(1550)?.good).toBeGreaterThanOrEqual(998);
  expect(at(1550)?.good).toBeLessThanOrEqual(1002);
  expect(at(3000)?.good).toBe(1200);
  rows.forEach((row, i) => {
    const phase = row.t % CYCLE;
    const before = rows[i - 1]?.v.good ?? 0;
    if (phase < 50 || phase >= 550) expect(row.v.good).toBe(before);
  });
  expect(at(580)).toMatchObject({ docked: 1, open: 0 });
  expect(at(300)).toMatchObject({ docked: 1, open: 1, label: "running" });
  expect(at(700)).toMatchObject({ docked: 0, open: 0, label: "idle", reason: "no_trailer" });
});

test("sustained backlog: the dock averages its loading share of the rate and never exceeds it", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      dockStage({ buffer: { capacity: 1_000_000, seed: { lots: 5, units_per_lot: 10_000 } } }),
    ]),
  ]);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(10 * CYCLE, 10);
  expect(Number(rig.value("dock1", "good_count"))).toBeGreaterThanOrEqual(10 * 500 - 5);
  expect(Number(rig.value("dock1", "good_count"))).toBeLessThanOrEqual(10 * 500 + 5);
});

test("a lot under QA review is not shipped even with the door open, then ships at the next trailer", () => {
  const rig = flowRig([
    flow([
      sourceStage(10),
      dockStage(
        {
          buffer: { capacity: 1_000_000 },
          release: { after_stage: "src", tests: 1, fail_rate: 0, review_s: 800 },
        },
        {},
      ),
    ]),
  ]);
  rig.runTo(540, 10);
  expect(rig.value("dock1", "state_label")).toBe("starved");
  expect(rig.value("dock1", "stop_reason")).toBe("qa_hold");
  expect(rig.value("dock1", "good_count")).toBe(0);
  rig.runTo(1000, 10);
  expect(rig.value("dock1", "qa_status")).toBe("released");
  expect(rig.value("dock1", "good_count")).toBe(0);
  rig.runTo(1110, 10);
  expect(Number(rig.value("dock1", "good_count"))).toBeGreaterThan(50);
  expect(Number(rig.value("dock1", "good_count"))).toBeLessThanOrEqual(70);
});

test("units_staged is the dock's real queue: shipped units leave it, held units stay, rejected units leave unshipped", () => {
  const stocked = stockRig();
  record(stocked, 3000, 10, () => {
    const staged = Number(stocked.value("dock1", "units_staged"));
    const accounted = staged + Number(stocked.value("dock1", "good_count"));
    // at most the one case on the loader has left staging without being counted yet
    expect(accounted).toBeGreaterThan(1199 - 1e-6);
    expect(accounted).toBeLessThanOrEqual(1200 + 1e-6);
  });
  expect(stocked.value("dock1", "units_staged")).toBe(0);

  const rig = flowRig([
    flow([
      sourceStage(10),
      dockStage(
        {
          buffer: { capacity: 1_000_000 },
          release: { after_stage: "src", tests: 1, fail_rate: 1, review_s: 800 },
        },
        {},
      ),
    ]),
  ]);
  rig.runTo(300, 10);
  rig.engine.runtime.triggerFault("src1", "stop");
  rig.runTo(540, 10);
  const held = Number(rig.value("dock1", "units_staged"));
  expect(held).toBeGreaterThanOrEqual(280);
  expect(rig.value("dock1", "qa_status")).toBe("pending");
  rig.runTo(1500, 10);
  expect(rig.value("dock1", "units_staged")).toBe(0);
  expect(rig.value("dock1", "good_count")).toBe(0);
  expect(Number(rig.value("dock1", "lots_rejected"))).toBeGreaterThanOrEqual(28);
});

const destinations = [
  { id: "DC-01", weight: 3 },
  { id: "DC-02", weight: 1 },
];

function shipments() {
  const rig = flowRig([
    flow([
      sourceStage(100),
      dockStage(
        { buffer: { capacity: 1_000_000, seed: { lots: 10, units_per_lot: 10_000 } } },
        { destinations },
      ),
    ]),
  ]);
  rig.engine.runtime.triggerFault("src1", "stop");
  const totals = (): [number, number] => [
    Number(rig.value("dock1", "shipped_dc_01")),
    Number(rig.value("dock1", "shipped_dc_02")),
  ];
  const windows: [number, number][] = [];
  let previous: [number, number] = [0, 0];
  rig.runTo(99 * CYCLE + 600, 50, () => {
    if (rig.now() % CYCLE !== 600) return;
    const now = totals();
    windows.push([now[0] - previous[0], now[1] - previous[1]]);
    previous = now;
  });
  return { rig, windows, totals };
}

test("each trailer ships to one weighted destination and the totals reconcile to cases shipped", () => {
  const { rig, windows, totals } = shipments();
  expect(windows).toHaveLength(100);
  for (const [a, b] of windows) {
    expect(a * b).toBe(0);
    expect(a + b).toBeGreaterThanOrEqual(499);
    expect(a + b).toBeLessThanOrEqual(501);
  }
  const first = windows.filter(([a]) => a > 0).length;
  expect(first).toBeGreaterThan(60);
  expect(first).toBeLessThan(90);
  const [a, b] = totals();
  expect(a + b).toBe(Number(rig.value("dock1", "good_count")));
  expect(rig.value("dock1", "shipment_seq")).toBe(100);
  const last = windows.at(-1);
  expect(rig.value("dock1", "last_destination")).toBe(last?.[0] ? "DC-01" : "DC-02");
  expect(rig.value("dock1", "last_destination_id")).toBe(last?.[0] ? 1 : 2);
});

test("destinations are deterministic from the seed", () => {
  expect(shipments().windows).toEqual(shipments().windows);
});

test("a batch stage after the trailer-gated dock is untouched by the gate", () => {
  const rig = flowRig([flow([sourceStage(10), batchStage("pack", ["pack1"], ["src"])])]);
  rig.runTo(400, 10);
  expect(rig.value("pack1", "shipment_seq")).toBeUndefined();
  expect(Number(rig.value("pack1", "good_count"))).toBeGreaterThan(0);
});

test("a case earned as the door closes waits for the next trailer: nothing ships or counts while loading is shut", () => {
  const rig = flowRig([
    flow([
      sourceStage(100),
      dockStage(
        { buffer: { capacity: 1_000_000, seed: { lots: 5, units_per_lot: 10_000 } } },
        { destinations: [{ id: "DC-01", weight: 1 }] },
      ),
    ]),
  ]);
  rig.engine.runtime.triggerFault("src1", "stop");
  const sample = () => ({
    good: Number(rig.value("dock1", "good_count")),
    shipped: Number(rig.value("dock1", "shipped_dc_01")),
    open: Number(rig.value("dock1", "loading_open")),
    seq: Number(rig.value("dock1", "shipment_seq")),
  });
  const rows = record(rig, 3 * CYCLE + 100, 1, sample);
  let reopened = 0;
  rows.forEach((row, i) => {
    const before = rows[i - 1]?.v;
    if (!before) return;
    if (row.v.open === 0) {
      expect(row.v.good).toBe(before.good);
      expect(row.v.shipped).toBe(before.shipped);
    } else if (before.open === 0 && row.v.seq > 0 && before.good > 0) {
      reopened++;
      expect(row.v.good).toBeGreaterThan(before.good);
    }
    expect(row.v.shipped).toBe(row.v.good);
  });
  expect(reopened).toBe(3);
});
