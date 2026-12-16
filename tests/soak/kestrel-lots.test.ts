import { afterAll, describe, expect, test } from "bun:test";
import type { LotReport } from "../../packages/core/src/line/plant-flow-runtime.ts";
import { bootKestrel, type KestrelRig } from "../validation/kestrel-rig.ts";

const HOUR = 3600;
const DAY = 24 * HOUR;
const MULTIPLIER = 600;
const DAYS = 10;
const FLOW = "patch";
const STAGES = [
  "dispense",
  "kettle",
  "mix",
  "coat",
  "cure-b",
  "cure-a",
  "cut",
  "pouch",
  "carton",
  "case",
  "dock",
] as const;
const FIFO_STAGES = ["cure-b", "cure-a", "cut", "pouch", "carton", "case", "dock"] as const;
const SAMPLED = [
  "slot-die-coater-01",
  "curing-room-b-01",
  "curing-room-a-01",
  "die-cutter-01",
  "pouching-machine-01",
  "cartoner-01",
  "case-packer-01",
  "dock-counter-01",
] as const;
const EPS = 1e-6;
/** Lots seeded into the dock buffer, QA-released before boot; they take lot numbers 1 to 36. */
const DOCK_STOCK_LOTS = 36;
/** One rack: ten rolls of 427.5 m cut at a 150 mm pitch. */
const PATCHES_PER_RACK = 28_500;

const rigs: KestrelRig[] = [];
afterAll(async () => {
  await Promise.all(rigs.map((r) => r.close()));
});

const ledger = (lot: LotReport, stage: string) => {
  const entry = lot.stages.get(stage);
  if (!entry) throw new Error(`No ledger for ${lot.lot} at ${stage}.`);
  return entry;
};

interface Run {
  readonly rig: KestrelRig;
  readonly lots: readonly LotReport[];
  readonly seen: ReadonlyMap<string, ReadonlySet<string>>;
}

async function simulate(): Promise<Run> {
  const rig = await bootKestrel({ multiplier: MULTIPLIER });
  rigs.push(rig);
  const seen = new Map<string, Set<string>>(SAMPLED.map((id) => [id, new Set()]));
  const shiftStarts = [0, 8, 24, 32, 48, 56].map((h) => h * HOUR);
  const dock = () => rig.num("dock-counter-01", "good_count");
  let opening = dock();
  expect(rig.value("dock-counter-01", "qa_status")).toBe("released");
  expect(rig.value("dock-counter-01", "lots_released")).toBe(0);
  for (let t = 0; t < (DAYS * DAY) / MULTIPLIER; t++) {
    const now = t * MULTIPLIER;
    if (shiftStarts.includes(now)) opening = dock();
    if (shiftStarts.includes(now - HOUR)) expect(dock()).toBeGreaterThan(opening);
    if (now === 3 * DAY) {
      const lots = rig.engine.runtime.lines.flowLots(FLOW);
      const status = (s: string) => lots.filter((l) => l.qa.get("dock") === s).length;
      expect(status("released")).toBeGreaterThanOrEqual(DOCK_STOCK_LOTS + 10);
      expect(status("pending")).toBeGreaterThanOrEqual(4);
      expect(status("rejected")).toBe(rig.num("dock-counter-01", "lots_rejected"));
      expect(rig.num("dock-counter-01", "lots_released")).toBe(
        status("released") - DOCK_STOCK_LOTS,
      );
    }
    rig.tick();
    for (const id of SAMPLED) {
      const lot = String(rig.value(id, "lot_id"));
      if (lot) seen.get(id)?.add(lot);
    }
  }
  expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  return { rig, lots: rig.engine.runtime.lines.flowLots(FLOW), seen };
}

let tenDaysRun: Promise<Run> | undefined;
const tenDays = (): Promise<Run> => {
  tenDaysRun ??= simulate();
  return tenDaysRun;
};

describe("Kestrel lots over ten simulated days", () => {
  test("a coated lot cures 96 h in room B then 48 h in room A, strictly FIFO", async () => {
    const { lots } = await tenDays();
    const cured = lots.filter((l) => ledger(l, "cure-a").firstOut !== undefined);
    expect(cured.length).toBeGreaterThanOrEqual(25);
    let coated = 0;
    for (const lot of cured) {
      const coatedAt = ledger(lot, "coat").firstOut;
      const b = ledger(lot, "cure-b");
      const a = ledger(lot, "cure-a");
      if (coatedAt === undefined || b.firstIn === undefined || b.firstOut === undefined) continue;
      if (a.firstIn === undefined || a.firstOut === undefined) continue;
      coated++;
      expect(b.firstIn).toBeGreaterThanOrEqual(coatedAt);
      expect(b.firstOut - coatedAt).toBeGreaterThanOrEqual(96 * HOUR - EPS);
      expect(b.firstOut - b.firstIn).toBeGreaterThanOrEqual(96 * HOUR - EPS);
      expect(a.firstIn).toBeGreaterThanOrEqual(b.firstOut);
      expect(a.firstOut - a.firstIn).toBeGreaterThanOrEqual(48 * HOUR - EPS);
    }
    expect(coated).toBeGreaterThanOrEqual(8);
    for (const stage of FIFO_STAGES) {
      const exits = lots
        .filter((l) => ledger(l, stage).firstOut !== undefined)
        .sort((x, y) => x.seq - y.seq)
        .map((l) => ledger(l, stage).firstOut ?? 0);
      expect(exits.length).toBeGreaterThanOrEqual(20);
      expect(exits).toEqual([...exits].sort((x, y) => x - y));
    }
  });

  test("the lot id is the same at coater, both rooms, cutter, pouch, carton, case and dock", async () => {
    const { lots, seen } = await tenDays();
    const shipped = lots.filter(
      (l) =>
        ledger(l, "dispense").firstIn !== undefined && ledger(l, "dock").firstOut !== undefined,
    );
    // Startup smoke floor: two live lots ship inside the window. The first live lot's critical
    // path is guarded by its own test with the arithmetic.
    expect(shipped.length).toBeGreaterThanOrEqual(2);
    for (const lot of shipped) {
      for (const stage of STAGES) expect(ledger(lot, stage).firstIn).toBeDefined();
      expect(lot.lot).toBe(`${lot.lot.split("-")[0]}-${String(lot.seq).padStart(6, "0")}`);
    }
    const everywhere = shipped.filter((l) =>
      SAMPLED.every((id) => seen.get(id)?.has(l.lot) ?? false),
    );
    expect(everywhere.length).toBeGreaterThanOrEqual(2);
    for (const id of SAMPLED)
      for (const lot of seen.get(id) ?? []) expect(lots.some((l) => l.lot === lot)).toBe(true);
  });

  test("the first live lot ships after its cure and review, and within the hours the cutter backlog needs", async () => {
    const { lots } = await tenDays();
    const live = lots.filter((l) => ledger(l, "coat").firstOut !== undefined);
    const first = live.reduce((a, b) => (b.seq < a.seq ? b : a));
    const coatedAt = ledger(first, "coat").firstOut ?? 0;
    const shippedAt = ledger(first, "dock").firstOut;
    expect(shippedAt).toBeDefined();
    // Lower bound: 96 h in room B + 48 h in room A, then the 24 h review after its last case.
    const earliest = coatedAt + (96 + 48 + 24) * HOUR;
    expect(shippedAt ?? 0).toBeGreaterThanOrEqual(earliest - EPS);
    for (const lot of live) {
      const at = ledger(lot, "dock").firstOut;
      if (at !== undefined)
        expect(at).toBeGreaterThanOrEqual((ledger(lot, "coat").firstOut ?? 0) + 168 * HOUR - EPS);
    }
    // Upper bound. The cutter is off from Friday 22:00 (hour 112) to Monday 06:00 (hour 168), so
    // the first live lot is cured long before the cutter reaches it and queues behind the seeded
    // racks still uncut at hour 168, which FIFO cuts first. Working time for those racks plus
    // its own: (backlog + 1) x 85.07 min (28,500 patches at 335/min) and the mean sanitation
    // chain, 32.4 min a rack (see below). Monday gives 14.5 net hours in a 16 h span (two 8 h
    // shifts, 1.5 h of breaks) then 8 h off; beyond that, work stretches by 16 / 14.5 for breaks.
    // The lot's last case follows its cut within a rack, then the 24 h review, plus one rack of
    // margin. A lost shift (8 h) or an extra clean per rack (about 3 h) breaks the bound.
    const backlog = lots.filter(
      (l) =>
        l.seq > DOCK_STOCK_LOTS &&
        l.seq < first.seq &&
        (l.stages.get("cut")?.firstOut ?? 0) >= 168 * HOUR - EPS,
    ).length;
    const rackH = 85.07 / 60 + 32.4 / 60;
    const workH = (backlog + 1) * rackH;
    const monday = 14.5;
    const elapsedH = workH <= monday ? workH : 16 + 8 + (workH - monday) * (16 / 14.5);
    const latest = Math.max(coatedAt + 144 * HOUR, 168 * HOUR) + (elapsedH + 24 + rackH) * HOUR;
    expect(backlog).toBeGreaterThanOrEqual(5);
    expect(shippedAt ?? Infinity).toBeLessThanOrEqual(latest);
  });

  test("per-lot balance is exact: patches = pouches + scrap, cartons and cases = pack counts plus partial packs", async () => {
    const { rig, lots } = await tenDays();
    const perCarton = rig.engine.runtime.getAsset(rig.id("cartoner-01"))?.parameters
      .pouches_per_carton;
    const perCase = rig.engine.runtime.getAsset(rig.id("case-packer-01"))?.parameters
      .cartons_per_case;
    expect(perCarton).toBe(12);
    expect(perCase).toBe(10);
    const packed = lots.filter((l) => l.qa.has("dock") && l.seq > DOCK_STOCK_LOTS);
    expect(packed.length).toBeGreaterThanOrEqual(15);
    let seeded = 0;
    let partial = 0;
    for (const lot of packed) {
      const cut = ledger(lot, "cut");
      const pouch = ledger(lot, "pouch");
      const carton = ledger(lot, "carton");
      const pack = ledger(lot, "case");
      if (cut.seeded > 0) seeded++;
      expect(cut.made + cut.scrapCycle).toBe(PATCHES_PER_RACK);
      expect(pouch.received).toBe(cut.made);
      expect(pouch.made + pouch.scrapCycle).toBe(cut.made);
      const scrap = cut.scrapCycle + pouch.scrapCycle;
      expect(PATCHES_PER_RACK).toBe(pouch.made + scrap);
      expect(scrap).toBeGreaterThan(0);
      expect(scrap).toBeLessThan(PATCHES_PER_RACK * 0.1);
      expect(carton.taken).toBe(pouch.made);
      expect(carton.made + carton.scrapCycle).toBe(Math.ceil(pouch.made / 12));
      expect(pack.taken).toBe(carton.made);
      expect(pack.made + pack.scrapCycle).toBe(Math.ceil(carton.made / 10));
      if (pouch.made % 12 > 0 || carton.made % 10 > 0) partial++;
      const open = [pouch, carton, pack].map((l) => l.buffered + l.held);
      expect(open).toEqual([0, 0, 0]);
    }
    expect(seeded).toBeGreaterThanOrEqual(2);
    expect(partial).toBeGreaterThanOrEqual(packed.length - 1);
  });
});

describe("Kestrel QA release", () => {
  test("a lot that fails any of its 6 lab tests never reaches the dock", async () => {
    const rig = await bootKestrel({ multiplier: MULTIPLIER, failRate: 0.1 });
    rigs.push(rig);
    rig.tick((4 * DAY) / MULTIPLIER);
    const decided = rig.engine.runtime.lines
      .flowLots(FLOW)
      .filter((l) => ["released", "rejected"].includes(l.qa.get("dock") ?? ""));
    const rejected = decided.filter((l) => l.qa.get("dock") === "rejected");
    const released = decided.filter(
      (l) => l.qa.get("dock") === "released" && l.seq > DOCK_STOCK_LOTS,
    );
    expect(rejected.length).toBeGreaterThanOrEqual(3);
    expect(released.length).toBeGreaterThanOrEqual(3);
    for (const lot of rejected) {
      const dock = ledger(lot, "dock");
      expect(dock.made).toBe(0);
      expect(dock.taken).toBe(0);
      expect(dock.rejected + dock.buffered).toBe(ledger(lot, "case").made);
      expect(dock.rejected + dock.buffered).toBeGreaterThan(200);
    }
    for (const lot of released) expect(ledger(lot, "dock").rejected).toBe(0);
    const shipped = released.reduce((n, l) => n + ledger(l, "dock").made, 0);
    expect(rig.num("dock-counter-01", "good_count")).toBeGreaterThanOrEqual(shipped);
    expect(rig.num("dock-counter-01", "lots_rejected")).toBe(rejected.length);
    expect(rig.num("dock-counter-01", "lots_released")).toBe(released.length);
    const last = String(rig.value("dock-counter-01", "last_decided_lot_id"));
    expect(decided.find((l) => l.lot === last)?.qa.get("dock")).toBe(
      rig.value("dock-counter-01", "last_decision_status"),
    );
    expect(rig.num("dock-counter-01", "last_decision_time")).toBeGreaterThan(0);
    const mask = rig.num("dock-counter-01", "last_decision_failed_mask");
    expect(rig.value("dock-counter-01", "last_decision_status") === "rejected").toBe(mask > 0);
    // staging is the dock's real queue, rejected lots taken out; read a substep behind, a case apart at most
    expect(
      Math.abs(
        rig.num("dock-counter-01", "staging_cases") - rig.num("dock-counter-01", "units_staged"),
      ),
    ).toBeLessThanOrEqual(1);
  });
});
