import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { LotReport } from "../../packages/core/src/line/plant-flow-runtime.ts";
import { bootKestrel, type KestrelRig } from "../validation/kestrel-rig.ts";

/**
 * One simulated day of the built-in Kestrel plant in 10 s steps through the production scheduler.
 * Utilities across the shift change, with the lead compressor handed over at noon (the sequencer's
 * rotation set to 12 h for the run); the slow flow bindings (kettle water draw, coater rack
 * progress); and the cutter commanded to half speed mid-lot, then back to nominal.
 *
 * Run: bun test tests/soak/kestrel-day.test.ts --timeout 1800000
 */

const HOUR = 3600;
const STEP = 10;
const SHIFT_END_S = 16 * HOUR;
const ROTATION_H = 12;
/** After a handover the old lead can still finish its load cycle. */
const HANDOVER_GRACE_S = 300;
const CUTTER = "die-cutter-01";
const COATER = "slot-die-coater-01";
const NOMINAL_M_MIN = 50.25;
const SLOWED_AT_S = 600;
/** One rack: ten rolls of 427.5 m cut at a 150 mm pitch. */
const PATCHES_PER_RACK = 28_500;

interface Window {
  ticks: number;
  leadLoaded: number;
  chillerRunning: number;
  chillerKw: number;
}

const blank = (): Window => ({ ticks: 0, leadLoaded: 0, chillerRunning: 0, chillerKw: 0 });

interface Run {
  readonly rig: KestrelRig;
  readonly windows: { readonly day: Window; readonly night: Window };
  readonly leads: ReadonlyMap<number, number>;
  readonly leadStarts: number;
  readonly lagLoadedTicks: number;
  readonly header: { min: number; max: number; aroundHandover: { min: number; max: number } };
  readonly chillerOffUnderLoad: number;
  readonly water: { drawingTicks: number; fills: number; mismatched: number };
  readonly coater: {
    handovers: number;
    badRestarts: number;
    maxProgress: number;
    maxPositionGap: number;
  };
  readonly slowed: { lot: string; resumedAt: number | undefined };
}

let run: Run;
let activeRig: KestrelRig | undefined;

beforeAll(async () => {
  const started = performance.now();
  const rig = await bootKestrel({ multiplier: STEP });
  activeRig = rig;
  rig.engine.runtime.setParameter(rig.id("air-system-01"), "lead_rotation_h", ROTATION_H);
  const windows = { day: blank(), night: blank() };
  const leads = new Map<number, number>();
  const header = {
    min: Number.POSITIVE_INFINITY,
    max: Number.NEGATIVE_INFINITY,
    aroundHandover: { min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY },
  };
  let leadStarts = 0;
  let leadWasLoaded = false;
  let lagLoadedTicks = 0;
  let handoverAt = 0;
  let lastLead = rig.num("air-system-01", "lead_unit");
  if (rig.num("kettle-01", "water_draw_lpm") > 40) throw new Error("A fill is under way at boot.");
  const water = { drawingTicks: 0, fills: 0, mismatched: 0 };
  let previousDraw = rig.num("kettle-01", "water_draw_lpm");
  let drawBefore = previousDraw;
  const coater = { handovers: 0, badRestarts: 0, maxProgress: 0, maxPositionGap: 0 };
  let racks = rig.num(COATER, "good_count");
  let previousProgress = rig.num(COATER, "rack_progress");
  let restartPeak = 0;
  let restartWindow = 0;
  const stage1 = Number(
    rig.engine.runtime.getAsset(rig.id("process-chiller-01"))?.parameters.stage1_on_load_pu,
  );
  let chillerOffUnderLoad = 0;
  let demanded = false;
  let slowedLot = "";
  let resumedAt: number | undefined;
  const setSpeed = async (speed: number) => {
    const result = await rig.engine.execute({
      type: "invokeMethod",
      assetId: rig.id(CUTTER),
      method: "SetSpeed",
      arguments: { speed_m_min: speed },
    });
    if (!result.success) throw new Error(`SetSpeed failed: ${result.error}`);
  };
  while (rig.simTime() < 24 * HOUR) {
    rig.tick();
    const t = rig.simTime();
    // utilities
    const lead = rig.num("air-system-01", "lead_unit");
    leads.set(Math.floor(t / (ROTATION_H * HOUR)), lead);
    if (lead !== lastLead) handoverAt = t;
    lastLead = lead;
    const loaded = [1, 2].map((u) => rig.value(`air-compressor-0${u}`, "running") === true);
    const leadLoaded = loaded[lead - 1] === true;
    if (leadLoaded && !leadWasLoaded) leadStarts++;
    leadWasLoaded = leadLoaded;
    const settled = t - handoverAt > HANDOVER_GRACE_S;
    if (settled && loaded[2 - lead]) lagLoadedTicks++;
    const pressure = rig.num("air-system-01", "header_pressure");
    header.min = Math.min(header.min, pressure);
    header.max = Math.max(header.max, pressure);
    if (Math.abs(t - ROTATION_H * HOUR) <= HOUR) {
      header.aroundHandover.min = Math.min(header.aroundHandover.min, pressure);
      header.aroundHandover.max = Math.max(header.aroundHandover.max, pressure);
    }
    const w = t < SHIFT_END_S ? windows.day : windows.night;
    w.ticks++;
    if (leadLoaded) w.leadLoaded++;
    if (rig.value("process-chiller-01", "compressor_active") === true) w.chillerRunning++;
    w.chillerKw += rig.num("process-chiller-01", "cooling_load_kw");
    // staged on load: a tick to see the demand, then the first stage must be on
    const active = rig.value("process-chiller-01", "compressor_active") === true;
    const demand = rig.num("process-chiller-01", "cooling_load_pu") > stage1 * 1.1;
    if (!active && demand && demanded) chillerOffUnderLoad++;
    demanded = demand;
    // kettle water: the loop reads the kettle's draw one tick behind, within the kettle's sensor noise
    const draw = rig.num("kettle-01", "water_draw_lpm");
    const delivered = rig.num("purified-water-01", "delivered_draw_lpm");
    // a fill that starts or ends inside a 10 s step reaches the loop, a tick later, as a part-step average
    const steady = draw > 40 === previousDraw > 40 && previousDraw > 40 === drawBefore > 40;
    if (steady && Math.min(Math.abs(delivered - draw), Math.abs(delivered - previousDraw)) >= 2)
      water.mismatched++;
    if (draw > 40 && previousDraw <= 40) water.fills++;
    drawBefore = previousDraw;
    previousDraw = draw;
    if (draw > 40) water.drawingTicks++;
    // coater: the rack progress restarts on each rack the flow hands on, a tick behind the flow
    const progress = rig.num(COATER, "rack_progress");
    coater.maxProgress = Math.max(coater.maxProgress, progress);
    const edge = restartWindow > 0 || rig.num(COATER, "good_count") > racks;
    if (rig.num(COATER, "good_count") > racks) {
      coater.handovers++;
      racks = rig.num(COATER, "good_count");
      restartPeak = previousProgress;
      restartWindow = 2;
    }
    // the restart shows on the handover tick or, read a substep behind, the one after
    if (restartWindow > 0) {
      restartWindow--;
      if (progress < 2) {
        if (restartPeak <= 95) coater.badRestarts++;
        restartWindow = 0;
      } else if (restartWindow === 0) coater.badRestarts++;
    }
    previousProgress = progress;
    const cycle = rig.num(COATER, "cycle_progress");
    if (!edge)
      coater.maxPositionGap = Math.max(
        coater.maxPositionGap,
        Math.abs(progress - Math.min(100 * cycle, 99.9)),
      );
    // cutter: half speed from 10 minutes in until the lot it is cutting leaves
    if (t >= SLOWED_AT_S && slowedLot === "") {
      slowedLot = String(rig.value(CUTTER, "lot_id"));
      await setSpeed(NOMINAL_M_MIN / 2);
    } else if (slowedLot && resumedAt === undefined && rig.value(CUTTER, "lot_id") !== slowedLot) {
      resumedAt = t;
      await setSpeed(NOMINAL_M_MIN);
    }
  }
  if (previousDraw > 40)
    throw new Error("A fill is under way at the end; move the end of the run.");
  run = {
    rig,
    windows,
    leads,
    leadStarts,
    lagLoadedTicks,
    header,
    chillerOffUnderLoad,
    water,
    coater,
    slowed: { lot: slowedLot, resumedAt },
  };
  console.log(
    `kestrel-day: 24 h at ${STEP} s in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
});

afterAll(async () => {
  await activeRig?.close();
});

describe("Kestrel utilities over 24 simulated hours", () => {
  test("the sequencer hands the lead to compressor 02 at the rotation; the lead loads and unloads, the lag unit stays unloaded", () => {
    expect([...run.leads.values()]).toEqual([1, 2, 1]);
    expect(run.leadStarts).toBeGreaterThan(50);
    for (const w of [run.windows.day, run.windows.night]) {
      expect(w.leadLoaded / w.ticks).toBeGreaterThan(0.1);
      expect(w.leadLoaded / w.ticks).toBeLessThan(0.8);
    }
    expect(run.lagLoadedTicks).toBe(0);
  });

  test("the header holds its band, across the handover too", () => {
    expect(run.header.min).toBeGreaterThan(7.0);
    expect(run.header.max).toBeLessThan(9.0);
    expect(run.header.aroundHandover.min).toBeGreaterThan(7.0);
    expect(run.header.aroundHandover.max).toBeLessThan(9.0);
  });

  test("the chiller runs whenever its consumers demand more than its first stage, and carries the curing rooms after the shift", () => {
    const { day, night } = run.windows;
    // with the hall on the real weather, a cool morning with no batch in the mixers leaves it nothing to do
    expect(run.chillerOffUnderLoad).toBe(0);
    expect(day.chillerRunning / day.ticks).toBeGreaterThan(0.85);
    expect(night.chillerRunning / night.ticks).toBeGreaterThan(0.85);
    expect(night.chillerKw / night.ticks).toBeGreaterThan(1);
    expect(day.chillerKw / day.ticks).toBeGreaterThan(night.chillerKw / night.ticks);
    for (const room of ["curing-room-b-01", "curing-room-a-01"])
      expect(run.rig.num(room, "lots_flagged")).toBe(0);
  });
});

describe("Kestrel slow flow bindings", () => {
  test("the purified water loop follows the kettle's fill, about five minutes a batch", () => {
    const { water } = run;
    expect(water.fills).toBeGreaterThanOrEqual(6);
    expect(water.mismatched).toBe(0);
    // five minutes of the recipe, spread over the real batch, sampled in 10 s steps; the 400 L a
    // batch is checked at fine steps in tests/validation (machine phases)
    const secondsPerBatch = (water.drawingTicks * STEP) / water.fills;
    expect(secondsPerBatch).toBeGreaterThan(270);
    expect(secondsPerBatch).toBeLessThan(340);
  });

  test("the coater's rack progress restarts on each rack the flow hands on and tracks the coating cycle", () => {
    const { coater } = run;
    expect(coater.handovers).toBeGreaterThanOrEqual(6);
    expect(coater.badRestarts).toBe(0);
    expect(coater.maxProgress).toBeLessThanOrEqual(99.9);
    expect(coater.maxPositionGap).toBeLessThan(0.1);
  });
});

describe("Kestrel cutter speed command", () => {
  const ledger = (lot: LotReport, stage: string) => {
    const entry = lot.stages.get(stage);
    if (!entry) throw new Error(`No ledger for ${lot.lot} at ${stage}.`);
    return entry;
  };

  test("half speed mid-lot doubles the rest of the rack's cut, and the lot still balances to the patch", () => {
    const { rig, slowed } = run;
    expect(slowed.resumedAt).toBeDefined();
    const lot = rig.engine.runtime.lines.flowLots("patch").find((l) => l.lot === slowed.lot);
    if (!lot) throw new Error(`No lot ${slowed.lot}.`);
    const cut = ledger(lot, "cut");
    const pouch = ledger(lot, "pouch");
    expect(cut.made + cut.scrapCycle).toBe(PATCHES_PER_RACK);
    expect(pouch.received).toBe(cut.made);
    expect(pouch.made + pouch.scrapCycle).toBe(cut.made);
    // nominal: 28,500 / 335 = 85.1 min. Ten minutes at full speed, the other 75.1 at half take 150.1:
    // about 160 min, done before the 09:00 break
    const minutes = ((slowed.resumedAt ?? 0) - (cut.firstIn ?? 0)) / 60;
    expect(minutes).toBeGreaterThan(155);
    expect(minutes).toBeLessThan(170);
    expect(rig.num(CUTTER, "speed_setpoint")).toBe(NOMINAL_M_MIN);
  });
});
