import { calendarAt } from "./calendar.ts";
import {
  loadingOpen,
  nextTrailerEvent,
  recordShipped,
  syncShipment,
  trailerOf,
} from "./plant-flow-dock.ts";
import { inControl, settleHold } from "./plant-flow-hold.ts";
import { checkDimension, wearStop } from "./plant-flow-inspection.ts";
import {
  advanceQa,
  closeCounted,
  count,
  deliver,
  expirePending,
  expireRuns,
  ledgerOf,
  newLot,
  nextScheduled,
  peekScheduled,
  pendingExpiry,
  purgeRejected,
  releasable,
  startClean,
  upstreamOpen,
} from "./plant-flow-material.ts";
import { completeSerial } from "./plant-flow-serial.ts";
import {
  EPS,
  type Flow,
  type FlowStation,
  isSource,
  type Run,
  ratioOf,
  type Stage,
  setState,
  unitsOf,
  type Work,
} from "./plant-flow-types.ts";
import { resolveState } from "./resolve-state.ts";

type Calendar = ReturnType<typeof calendarAt>;
type BatchStage = Extract<Stage["config"], { mode: "batch" }>;
type RateStage = Extract<Stage["config"], { mode: "rate" }>;

const newWork = (lot: Work["lot"], planned: number, run?: Run): Work => ({
  lot,
  taken: 0,
  planned,
  outWhole: 0,
  acc: 0,
  pending: 0,
  run,
  flushed: false,
  readyAt: 0,
  inputGap: 0,
});

const outRatePerS = (s: FlowStation): number =>
  s.stage.config.mode === "rate" ? (s.stage.config.rate_per_min / 60) * s.effects.derate : 0;

const cycleLength = (s: FlowStation): number =>
  s.stage.config.mode === "batch" ? (s.stage.config.cycle_s * s.factor) / s.effects.derate : 1;

/** Scrap count among `units` outputs: whole expected units plus one seeded draw for the fraction. */
function scrapOf(flow: Flow, s: FlowStation, units: number): number {
  const expected = units * s.effects.scrap;
  if (expected <= 0) return 0;
  const whole = Math.floor(expected + EPS);
  const extra = (flow.env.rng(s.id)?.next() ?? 1) < expected - whole ? 1 : 0;
  return Math.min(units, whole + extra);
}

/** Resolve everything that happens at `time` without time passing, until nothing changes. */
export function settle(flow: Flow, time: number): void {
  const calendar = calendarAt(flow.shifts, time);
  const stock = flow.stages[0]?.stock;
  if (stock && stock.refillAt <= time + EPS) {
    stock.received += stock.lotSize;
    stock.refillAt = Infinity;
  }
  for (let pass = 0; pass < 100_000; pass++) {
    let changed = advanceQa(flow, time);
    for (let i = flow.stages.length - 1; i >= 0; i--) {
      const stage = flow.stages[i];
      if (!stage) continue;
      changed = cleanBuffer(stage, time) || changed;
      for (const s of stage.stations) {
        changed =
          (stage.config.mode === "hold"
            ? settleHold(flow, s, time)
            : settleStation(flow, s, time, calendar)) || changed;
        changed = closeCounted(s) || changed;
      }
    }
    if (!changed) return;
  }
}

function cleanBuffer(stage: Stage, time: number): boolean {
  let changed = expireRuns(stage, time);
  for (let i = stage.buffer.length - 1; i >= 0; i--)
    if ((stage.buffer[i]?.units ?? 1) <= EPS) {
      stage.buffer.splice(i, 1);
      changed = true;
    }
  return changed;
}

function settleStation(flow: Flow, s: FlowStation, time: number, calendar: Calendar): boolean {
  const trailer = trailerOf(s.stage);
  if (trailer) syncShipment(flow, s, time);
  let changed = bankEarned(flow, s, time);
  changed = releaseSpentRun(flow, s, time) || changed;
  changed = retireCompleted(s, time) || changed;
  const stop = s.minorStop;
  if (stop && s.phase === "cycle" && stop.remaining <= EPS) {
    stop.until = time + stop.duration();
    stop.remaining = stop.interval();
  }
  const gate = gateOf(flow, s, time, calendar);
  if (gate.state !== "running") {
    setState(s, gate.state, gate.reason);
    return changed;
  }
  const closed = !!trailer && !loadingOpen(flow, trailer, time);
  changed = purgeRejected(s.stage) || changed;
  if (!closed) {
    changed =
      (s.stage.config.mode === "batch" ? settleBatch(flow, s, time) : settleRate(flow, s, time)) ||
      changed;
    changed = retireCompleted(s, time) || changed;
  }
  const w = s.work;
  if (closed) setState(s, "idle", "no_trailer");
  else if (w && w.pending > 0) setState(s, "blocked", "blocked");
  else if (w && !isWorking(s)) setState(s, "starved", "starved");
  else if (w) setState(s, "running", "");
  else {
    const head = s.stage.buffer[0];
    const held = !!s.stage.config.release && !!head && !releasable(s.stage, head);
    setState(s, "starved", held ? "qa_hold" : "starved");
  }
  return changed;
}

function gateOf(flow: Flow, s: FlowStation, time: number, calendar: Calendar) {
  let planned = "";
  if (calendar.onBreak) planned = "break";
  else if (flow.env.manualStop(s.id)) planned = "manual_stop";
  else if (time < s.cleanUntil - EPS) planned = s.stage.tracked ? "changeover" : "sanitation";
  return resolveState({
    scheduled: calendar.scheduled,
    planned,
    fault:
      s.effects.stop ||
      wearStop(flow, s) ||
      (s.minorStop && time < s.minorStop.until - EPS ? "minor_stop" : ""),
    blocked: false,
    starved: false,
  });
}

/** A rate station waiting for more of its lot to arrive is starved, not running. */
function isWorking(s: FlowStation): boolean {
  const w = s.work;
  if (!w) return false;
  if (s.stage.config.mode === "batch") return true;
  return isSource(s.stage) || (!!w.run && w.run.units > EPS) || w.acc >= 1 - EPS;
}

/** `startWork` found nothing to start, or began a sanitation: true for the latter. */
const cleaning = (s: FlowStation, time: number): boolean => s.cleanUntil > time + EPS;

function startWork(flow: Flow, s: FlowStation, time: number): Work | undefined {
  const stage = s.stage;
  const config = stage.config as BatchStage | RateStage;
  if (isSource(stage)) {
    const size = Math.max(1, Math.round(config.emit));
    const quota = flow.config.serials?.pieces_per_lot;
    let lot = s.openLot;
    if (!lot && startClean(s, peekScheduled(flow), time)) return undefined;
    const stock = stage.stock;
    if (stock && stock.consumed >= stock.received) return undefined;
    if (!lot && quota && !flow.env.admit(flow, quota)) return undefined;
    if (stock) {
      stock.consumed++;
      if (stock.consumed === stock.received) stock.refillAt = time + stock.transferSeconds;
    }
    if (!lot) {
      flow.sourceLots++;
      lot = newLot(flow, nextScheduled(flow), time, 0);
      ledgerOf(lot, stage).firstIn = time;
      count(s, lot, 0);
    }
    lot.created += size;
    const work = newWork(lot, size);
    if (quota) {
      s.openLot = lot.created < quota ? lot : undefined;
      const serialSeq = (lot.seq - 1) * quota + lot.created;
      work.serial = { serialId: `${flow.runId}:${serialSeq}`, serialSeq, history: [] };
    }
    return work;
  }
  const head = stage.buffer[0];
  if (!head || !releasable(stage, head)) return undefined;
  if (config.mode === "rate") {
    if (startClean(s, head.lot, time)) return undefined;
    head.claims++;
    ledgerOf(head.lot, stage).firstIn ??= time;
    count(s, head.lot, 0);
    return newWork(head.lot, 0, head);
  }
  const take = stage.config.take;
  const runs = head.serial ? [head] : stage.buffer.filter((r) => r.lot === head.lot);
  const available = unitsOf(runs);
  const n = available >= take - EPS ? take : upstreamOpen(stage, head.lot) ? 0 : available;
  if (n <= EPS || (!stage.tracked && startClean(s, head.lot, time))) return undefined;
  let left = n;
  let gap = 0;
  for (const run of runs) {
    const used = Math.min(run.units, left);
    run.units -= used;
    left -= used;
    if (run.units <= EPS) {
      gap += run.gap;
      stage.buffer.splice(stage.buffer.indexOf(run), 1);
    }
    if (left <= EPS) break;
  }
  const ledger = ledgerOf(head.lot, stage);
  ledger.taken += n;
  ledger.firstIn ??= time;
  const work = newWork(head.lot, Math.max(1, Math.ceil((stage.config.emit * n) / take - EPS)));
  if (head.serial) work.serial = head.serial;
  work.taken = n;
  work.inputGap = gap;
  count(s, head.lot, 0);
  return work;
}

/**
 * Work the station earned in the interval just ended is booked whatever the calendar says: a batch
 * that finished exactly at shift close is ready from that moment, and output that outlived its pot
 * life while the station was idle for the night is scrapped on time. Only starting and handing over
 * wait for the station to be allowed to run.
 */
function bankEarned(flow: Flow, s: FlowStation, time: number): boolean {
  const w = s.work;
  if (!w) return false;
  let changed = false;
  if (s.stage.config.mode === "batch") {
    if (s.phase === "cycle" && s.progress >= 1 - EPS) {
      const decision = checkDimension(flow, s, w, time);
      if (decision === "unavailable") return false;
      if (decision === "recheck") {
        s.progress = 0;
        return true;
      }
      const scrap = decision === "reject" ? 1 : scrapOf(flow, s, w.planned);
      s.scrap += scrap;
      ledgerOf(w.lot, s.stage).scrapCycle += scrap;
      w.pending = w.planned - scrap;
      w.readyAt = time;
      if (!isSource(s.stage) && w.taken < s.stage.config.take - EPS) s.shortCycles++;
      s.actual = time - s.started;
      s.phase = "out";
      if (scrap && w.serial) completeSerial(flow, s, w, null);
      changed = true;
    }
  } else {
    while (w.pending === 0 && w.acc >= 1 - EPS) {
      w.acc -= 1;
      w.outWhole += 1;
      changed = true;
      if (scrapOf(flow, s, 1) > 0) {
        s.scrap++;
        ledgerOf(w.lot, s.stage).scrapCycle++;
      } else {
        w.pending = 1;
        w.readyAt = time;
      }
    }
  }
  return expirePending(s, time) || changed;
}

function minorStops(flow: Flow, id: string, config: NonNullable<BatchStage["minor_stops"]>) {
  const rng = flow.env.fork(id, "plant-flow-stops");
  const draw = (mean: number) => Math.max(2 * EPS, -Math.log(1 - (rng?.next() ?? 0.5)) * mean);
  const interval = () => draw(3600 / config.rate_per_hour);
  return { interval, duration: () => draw(config.mean_s), remaining: interval(), until: 0 };
}

function settleBatch(flow: Flow, s: FlowStation, time: number): boolean {
  const stage = s.stage;
  const config = stage.config as BatchStage;
  let changed = false;
  if (s.phase === "idle") {
    if (s.work) return false;
    const work = startWork(flow, s, time);
    if (!work) return cleaning(s, time);
    s.work = work;
    s.phase = "cycle";
    s.progress = 0;
    s.started = time;
    if (config.minor_stops) s.minorStop ??= minorStops(flow, s.id, config.minor_stops);
    s.cycleRng ??= flow.env.fork(s.id, "plant-flow-cycle");
    s.factor =
      config.cycle_cv > 0 ? 1 + Math.abs(s.cycleRng?.nextGaussian(0, config.cycle_cv) ?? 0) : 1;
    changed = true;
  }
  const w = s.work;
  if (!w) return changed;
  if (s.phase === "out") {
    const gap = isSource(stage)
      ? 0
      : Math.max(0, w.planned - (config.emit * w.taken) / config.take);
    if (w.pending > 0 && deliver(s, w.lot, w.pending, time, w.readyAt, gap)) {
      s.good += w.pending;
      count(s, w.lot, w.pending);
      w.pending = 0;
      if (w.serial) completeSerial(flow, s, w, time);
      changed = true;
    }
  }
  return changed;
}

function settleRate(flow: Flow, s: FlowStation, time: number): boolean {
  const stage = s.stage;
  let changed = false;
  if (!s.work) {
    const work = startWork(flow, s, time);
    if (!work) return cleaning(s, time);
    s.work = work;
    s.phase = "cycle";
    s.started = time;
    changed = true;
  }
  const w = s.work;
  if (!w) return changed;
  const head = stage.buffer[0];
  if (!w.run && !w.flushed && head && head.lot === w.lot && releasable(stage, head)) {
    head.claims++;
    w.run = head;
    changed = true;
  }
  for (;;) {
    if (w.pending > 0) {
      if (!deliver(s, w.lot, w.pending, time, w.readyAt)) break;
      s.good += w.pending;
      count(s, w.lot, w.pending);
      recordShipped(s, w.pending);
      w.pending = 0;
      changed = true;
    }
    if (w.acc < 1 - EPS) break;
    changed = bankEarned(flow, s, time) || changed;
  }
  return changed;
}

function retireCompleted(s: FlowStation, time: number): boolean {
  const w = s.work;
  if (!w || w.pending !== 0) return false;
  if (s.stage.config.mode === "batch") {
    if (s.phase !== "out") return false;
  } else {
    const done = isSource(s.stage) ? w.outWhole >= w.planned : w.flushed && w.acc < 1 - EPS;
    if (!done) return false;
    if (w.run) w.run.claims--;
    s.actual = time - s.started;
  }
  s.work = undefined;
  s.phase = "idle";
  return true;
}

function releaseSpentRun(flow: Flow, s: FlowStation, time: number): boolean {
  const w = s.work;
  if (!w || s.stage.config.mode !== "rate" || isSource(s.stage)) return false;
  let changed = false;
  if (w.run && w.run.units <= EPS) {
    w.run.claims--;
    w.run = undefined;
    changed = true;
  }
  return closeLot(flow, s, time) || changed;
}

/**
 * The station's lot has no run here, nothing more is coming from upstream or another lot is waiting
 * at the head: the lot is closed, and the station settles its fractional remainder so the lot's
 * output is exactly round(input x ratio). Skipped while the head is the lot's own run, which the
 * station can still claim.
 */
function closeLot(flow: Flow, s: FlowStation, time: number): boolean {
  const w = s.work;
  if (!w || w.run || w.flushed) return false;
  const stage = s.stage;
  const head = stage.buffer[0];
  const ownHead = head?.lot === w.lot && releasable(stage, head);
  const queued = !!head && head.lot !== w.lot && releasable(stage, head);
  if (ownHead || !(queued || !upstreamOpen(stage, w.lot))) return false;
  bankEarned(flow, s, time);
  const ledger = ledgerOf(w.lot, stage);
  const emitted = ledger.made + ledger.scrapCycle + w.pending;
  w.flushed = true;
  w.acc = Math.max(0, Math.round(ledger.taken * ratioOf(stage)) - emitted);
  return true;
}

/** Lots in a room accrue qualifying cure while it is in control; a long loss of control flags them. */
function ageRoom(s: FlowStation, span: number): void {
  const control = s.stage.config.mode === "hold" ? s.stage.config.control : undefined;
  if (!control) return;
  for (const run of s.stage.room) {
    if (inControl(s)) {
      run.excursion = 0;
      continue;
    }
    run.lost += span;
    run.excursion += span;
    if (run.excursion > control.max_excursion_s + EPS) run.lot.flagged = true;
  }
}

/** Move time forward `span` seconds with no discrete event inside it. */
export function advance(flow: Flow, span: number): void {
  for (const stage of flow.stages)
    for (const s of stage.stations) {
      s.times.set(s.state, (s.times.get(s.state) ?? 0) + span);
      if (stage.config.mode === "hold" || (s.state !== "off_shift" && s.reason !== "break"))
        s.scheduled += span;
      if (stage.config.mode === "hold") ageRoom(s, span);
      const w = s.work;
      if (s.state !== "running" || !w) continue;
      if (stage.config.mode === "batch") {
        if (s.phase === "cycle") {
          s.progress += span / cycleLength(s);
          if (s.minorStop) s.minorStop.remaining -= span;
        }
      } else if (stage.config.mode === "rate") {
        const out = outRatePerS(s) * span;
        if (w.run) {
          const used = Math.min(w.run.units, out / ratioOf(stage));
          w.run.units -= used;
          w.taken += used;
          ledgerOf(w.lot, stage).taken += used;
          w.acc += used * ratioOf(stage);
        } else if (isSource(stage)) w.acc = Math.min(w.planned - w.outWhole, w.acc + out);
      }
    }
}

/** Earliest time after `time` at which something discrete happens. */
export function nextEvent(flow: Flow, time: number): number {
  let next = calendarAt(flow.shifts, time).next;
  const consider = (at: number): void => {
    if (at > time + EPS && at < next) next = at;
  };
  for (const stage of flow.stages) {
    const config = stage.config;
    if (stage.stock) consider(stage.stock.refillAt);
    const expiry = config.buffer?.expiry_s;
    if (expiry)
      for (const run of stage.buffer) if (run.claims === 0) consider(run.waitingSince + expiry);
    const head = stage.room[0];
    const room = stage.stations[0];
    if (head && room && config.mode === "hold" && (!config.control || inControl(room)))
      consider(head.enteredAt + head.lost + config.dwell_s);
    const drain = new Map<Run, number>();
    for (const s of stage.stations) {
      consider(s.cleanUntil);
      if (s.minorStop) consider(s.minorStop.until);
      const trailer = trailerOf(stage);
      if (trailer) consider(nextTrailerEvent(flow, trailer, time));
      const w = s.work;
      const potLife = w && w.pending > 0 ? pendingExpiry(s, w.lot) : undefined;
      if (w && potLife) consider(w.readyAt + potLife);
      if (s.state !== "running" || !w) continue;
      if (config.mode === "batch" && s.phase === "cycle") {
        consider(time + (1 - s.progress) * cycleLength(s));
        if (s.minorStop) consider(time + s.minorStop.remaining);
      }
      if (config.mode === "rate") {
        const rate = outRatePerS(s);
        if (w.pending === 0 && rate > 0) consider(time + Math.max(0, 1 - w.acc) / rate);
        if (w.run) drain.set(w.run, (drain.get(w.run) ?? 0) + rate / ratioOf(stage));
      }
    }
    for (const [run, rate] of drain) if (rate > 0) consider(time + run.units / rate);
  }
  for (const lot of flow.lots)
    for (const qa of lot.qa.values()) if (qa.status === "pending") consider(qa.decideAt);
  return next;
}
