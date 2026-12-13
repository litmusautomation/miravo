import { afterAll, describe, expect, test } from "bun:test";
import type { LotReport } from "../../../packages/core/src/line/plant-flow-runtime.ts";
import { bootKestrel, DAY, HOUR, type KestrelRig } from "../kestrel-rig.ts";

/**
 * Lots follow the material through Kestrel, stepped through the real scheduler over simulated
 * days: a lot coated at t leaves curing room B no sooner than t + 96 h and room A 48 h after it
 * entered, strictly FIFO; its lot id is the same at the coater, both rooms, cutter, pouching
 * machine, cartoner, case packer and dock; gel held past its 4 h pot life is scrapped; a lot that
 * fails a lab test never reaches the dock; and every lot's unit balance is exact.
 *
 * Run: bun test tests/validation/physical/proveit-kestrel-pharma-lots.test.ts
 */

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
  for (let t = 0; t < (DAYS * DAY) / MULTIPLIER; t++) {
    rig.tick();
    for (const id of SAMPLED) {
      const lot = String(rig.value(id, "lot_id"));
      if (lot) seen.get(id)?.add(lot);
    }
  }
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

describe("Kestrel gel pot life", () => {
  test("gel that waits more than 4 h for a stopped coater is scrapped, never coated", async () => {
    const rig = await bootKestrel({ multiplier: 60 });
    rigs.push(rig);
    const coater = rig.id("slot-die-coater-01");
    const scrap = () => rig.num("slot-die-coater-01", "scrap_count");
    rig.tick((3 * HOUR) / 60);
    expect(scrap()).toBe(0);
    rig.engine.runtime.setMemberValue(coater, "run_command", false);
    const stoppedAt = rig.simTime();
    let expiredAt: number | undefined;
    let before: LotReport[] = [];
    for (let t = 0; t < (9 * HOUR) / 60 && expiredAt === undefined; t++) {
      before = [...rig.engine.runtime.lines.flowLots(FLOW)];
      rig.tick();
      if (scrap() > 0) expiredAt = rig.simTime();
    }
    expect(expiredAt).toBeDefined();
    const lot = rig.engine.runtime.lines.flowLots(FLOW).find((l) => ledger(l, "coat").expired > 0);
    expect(lot).toBeDefined();
    if (!lot || expiredAt === undefined) return;
    const arrived = ledger(lot, "mix").firstOut ?? Infinity;
    expect(arrived).toBeGreaterThan(stoppedAt - 4 * HOUR);
    expect(expiredAt - arrived).toBeGreaterThanOrEqual(4 * HOUR);
    expect(expiredAt - arrived).toBeLessThan(4 * HOUR + 120);
    expect(ledger(lot, "coat").expired).toBe(400);
    expect(ledger(lot, "coat").scrapExpired).toBe(1);
    expect(ledger(lot, "coat").taken).toBe(0);
    expect(ledger(lot, "cure-b").firstIn).toBeUndefined();
    expect(before.length).toBeGreaterThan(0);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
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
  });
});

describe("Kestrel dock", () => {
  test("ships QA-released stock from the first hour of every shift over three days", async () => {
    const step = 60;
    const rig = await bootKestrel({ multiplier: step });
    rigs.push(rig);
    const shipped = new Map<number, number>();
    const dock = () => rig.num("dock-counter-01", "good_count");
    const shiftStarts = [0, 8, 24, 32, 48, 56].map((h) => h * HOUR);
    expect(rig.value("dock-counter-01", "qa_status")).toBe("released");
    expect(rig.value("dock-counter-01", "lots_released")).toBe(0);
    for (let t = 0; t <= 3 * DAY; t += step) {
      if (shiftStarts.includes(t) || shiftStarts.includes(t - HOUR)) shipped.set(t, dock());
      rig.tick();
    }
    for (const start of shiftStarts)
      expect(shipped.get(start + HOUR) ?? 0).toBeGreaterThan(shipped.get(start) ?? Infinity);
    const lots = rig.engine.runtime.lines.flowLots(FLOW);
    const status = (s: string) => lots.filter((l) => l.qa.get("dock") === s).length;
    expect(status("released")).toBeGreaterThanOrEqual(DOCK_STOCK_LOTS + 10);
    expect(status("pending")).toBeGreaterThanOrEqual(4);
    expect(status("rejected")).toBe(rig.num("dock-counter-01", "lots_rejected"));
    expect(rig.num("dock-counter-01", "lots_released")).toBe(status("released") - DOCK_STOCK_LOTS);
  });
});

describe("Kestrel dispatch", () => {
  const CYCLE = 2 * HOUR;
  const DOCKED = 45 * 60;
  const DOOR = 45;

  test("ships only while a trailer is docked and its door is open, to one weighted center per trailer", async () => {
    const step = 30;
    const rig = await bootKestrel({ multiplier: step });
    rigs.push(rig);
    const dock = "dock-counter-01";
    const centers = Array.from(
      { length: 14 },
      (_, i) => `shipped_dc_${String(i + 1).padStart(2, "0")}`,
    );
    const sent = () => centers.map((c) => rig.num(dock, c));
    let previous = rig.num(dock, "good_count");
    let before = sent();
    let windowTotal = 0;
    const perTrailer: number[] = [];
    for (let t = step; t <= 16 * HOUR; t += step) {
      rig.tick();
      const good = rig.num(dock, "good_count");
      const phase = t % CYCLE;
      const outside = phase > DOCKED - DOOR + step || (phase > 0 && phase <= DOOR - step);
      if (outside && phase !== 0) expect(good).toBe(previous);
      windowTotal += good - previous;
      previous = good;
      if (phase === 0) {
        const now = sent();
        const deltas = now.map((n, i) => n - (before[i] ?? 0));
        expect(deltas.filter((d) => d > 0)).toHaveLength(1);
        expect(deltas.reduce((a, b) => a + b, 0)).toBe(windowTotal);
        perTrailer.push(windowTotal);
        windowTotal = 0;
        before = now;
      }
    }
    expect(perTrailer).toHaveLength(8);
    for (const cases of perTrailer) {
      expect(cases).toBeGreaterThanOrEqual(300);
      expect(cases).toBeLessThanOrEqual(310);
    }
    expect(sent().reduce((a, b) => a + b, 0)).toBe(rig.num(dock, "good_count"));
    expect(String(rig.value(dock, "last_destination"))).toMatch(/^DC-(0[1-9]|1[0-4])$/);
    expect(rig.num(dock, "shipment_seq")).toBe(9);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  });

  test("the dock door follows the trailer cycle", async () => {
    const rig = await bootKestrel({ multiplier: 1 });
    rigs.push(rig);
    rig.tick(600);
    expect(rig.num("dock-counter-01", "trailer_presence")).toBe(1);
    expect(rig.value("dock-counter-01", "door_open")).toBe(true);
    rig.tick(3000);
    expect(rig.num("dock-counter-01", "trailer_docked")).toBe(0);
    expect(rig.num("dock-counter-01", "trailer_presence")).toBe(0);
    rig.tick(100);
    expect(rig.value("dock-counter-01", "door_open")).toBe(false);
  });
});

describe("Kestrel cure control", () => {
  test("over a simulated month with no manual fault, fewer than 2 % of lots are flagged for a cure excursion", async () => {
    const step = 600;
    const rig = await bootKestrel({ multiplier: step });
    rigs.push(rig);
    rig.tick((30 * DAY) / step);
    const lots = rig.engine.runtime.lines.flowLots(FLOW);
    expect(lots.length).toBeGreaterThan(200);
    const flagged = lots.filter((l) => l.flagged);
    expect(flagged.length / lots.length).toBeLessThan(0.02);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  });

  test("a heater failure that outlasts the band flags the lots in that room and no others", async () => {
    const rig = await bootKestrel({ multiplier: 60 });
    rigs.push(rig);
    rig.tick(60);
    const room = "curing-room-b-01";
    expect(rig.num(room, "lots_flagged")).toBe(0);
    rig.engine.runtime.triggerFault(rig.id(room), "heater_failure");
    let alarmed = false;
    for (let h = 0; h < 4; h++) {
      rig.tick(60);
      alarmed ||= rig.value(room, "excursion_alarm") === true;
    }
    expect(alarmed).toBe(true);
    expect(rig.num(room, "lots_flagged")).toBeGreaterThanOrEqual(23);
    expect(rig.num("curing-room-a-01", "lots_flagged")).toBe(0);
    expect(rig.value(room, "cure_in_control")).toBe(false);
    const flagged = rig.engine.runtime.lines.flowLots(FLOW).filter((l) => l.flagged);
    expect(flagged.length).toBe(rig.num(room, "lots_flagged"));
    rig.tick(60 * 2);
    expect(rig.value(room, "cure_in_control")).toBe(true);
  });
});

describe("Kestrel campaign changeover", () => {
  test("the cutter cleans 15 minutes between its two seeded rolls, the last msal10-l and the first msal10-s", async () => {
    const rig = await bootKestrel({ multiplier: 60 });
    rigs.push(rig);
    const lots = rig.engine.runtime.lines.flowLots(FLOW);
    const [before, after] = [DOCK_STOCK_LOTS + 1, DOCK_STOCK_LOTS + 2].map((seq) =>
      lots.find((l) => l.seq === seq),
    );
    expect(before?.product).toBe("msal10-l");
    expect(after?.product).toBe("msal10-s");
    const rows: { lot: string; cleaning: boolean }[] = [];
    for (let t = 0; t < 180; t++) {
      rig.tick();
      rows.push({
        lot: String(rig.value("die-cutter-01", "lot_id")),
        cleaning:
          rig.value("die-cutter-01", "state_label") === "down_planned" &&
          rig.value("die-cutter-01", "stop_reason") === "sanitation",
      });
    }
    const lastBefore = rows.findLastIndex((r) => r.lot === before?.lot);
    const firstAfter = rows.findIndex((r) => r.lot === after?.lot);
    expect(rows[0]?.lot).toBe(before?.lot);
    expect(firstAfter).toBeGreaterThan(lastBefore);
    const between = rows.slice(lastBefore + 1, firstAfter);
    expect(between.length).toBeGreaterThanOrEqual(15);
    expect(between.every((r) => r.cleaning)).toBe(true);
    expect(rig.engine.getMetrics().core.quarantinedAssetCount).toBe(0);
  });
});
