import {
  EPS,
  type Flow,
  type FlowStation,
  type Lot,
  type QaReason,
  type Run,
  ratioOf,
  type Stage,
  type StageLedger,
  unitsOf,
} from "./plant-flow-types.ts";

const LOT_HISTORY = 512;

export function emptyLedger(): StageLedger {
  return {
    received: 0,
    seeded: 0,
    taken: 0,
    expired: 0,
    rejected: 0,
    made: 0,
    scrapCycle: 0,
    scrapExpired: 0,
    firstIn: undefined,
    firstOut: undefined,
  };
}

export function ledgerOf(lot: Lot, stage: Stage): StageLedger {
  let ledger = lot.ledger.get(stage.id);
  if (!ledger) {
    ledger = emptyLedger();
    lot.ledger.set(stage.id, ledger);
  }
  return ledger;
}

/** Where a lot sits in the schedule: its product and the clean owed before its entry. */
export interface Placement {
  readonly product: Lot["product"];
  readonly cleanAfterMin: number;
}

/** Position in the schedule rotation: the entry and how many of its lots have already run. */
export interface ScheduleCursor {
  readonly entry: number;
  readonly done: number;
}

const placementAt = (flow: Flow, entry: number): Placement => {
  const product = flow.products.get(flow.config.schedule[entry]?.product ?? "");
  if (!product) throw new Error("plant flow schedule is empty");
  return { product, cleanAfterMin: flow.config.schedule[entry]?.clean_min ?? 0 };
};

/** Placement of the lot at `cursor`. */
export const placementOf = (flow: Flow, cursor: ScheduleCursor): Placement =>
  placementAt(flow, cursor.entry);

/** The cursor one lot on, or at the start of the next entry when `skipEntry`. */
export function stepCursor(flow: Flow, cursor: ScheduleCursor, skipEntry = false): ScheduleCursor {
  const { entry, done } = cursor;
  return skipEntry || done + 1 >= (flow.config.schedule[entry]?.lots ?? 1)
    ? { entry: (entry + 1) % flow.config.schedule.length, done: 0 }
    : { entry, done: done + 1 };
}

/** Placement of the next source lot; the rotation does not move. */
export const peekScheduled = (flow: Flow): Placement => placementOf(flow, flow.cursor);

/** Placement of the next source lot; advances the rotation. */
export function nextScheduled(flow: Flow): Placement {
  const placement = peekScheduled(flow);
  flow.cursor = stepCursor(flow, flow.cursor);
  return placement;
}

/** Create the next lot. Seeding keeps every lot (`retire` false): none is terminal yet, so scanning is wasted. */
export function newLot(
  flow: Flow,
  placement: Placement,
  time: number,
  created: number,
  retire = true,
): Lot {
  const { product, cleanAfterMin } = placement;
  const seq = flow.nextSeq++;
  const lot: Lot = {
    id: `${product.lot_prefix}-${String(seq).padStart(6, "0")}`,
    seq,
    product,
    createdAt: time,
    cleanAfterMin,
    created,
    qa: new Map(),
    ledger: new Map(),
    flagged: false,
  };
  flow.lots.push(lot);
  while (retire && flow.lots.length > LOT_HISTORY) {
    const done = flow.lots.findIndex((old) => old !== lot && isTerminal(flow, old));
    if (done < 0) break;
    flow.lots.splice(done, 1);
  }
  return lot;
}

/** A lot with no material anywhere and no review pending; only such lots leave the history. */
function isTerminal(flow: Flow, lot: Lot): boolean {
  for (const qa of lot.qa.values()) if (qa.status === "pending") return false;
  return !flow.stages.some((stage) => hasWork(stage, lot));
}

/** Append units of a lot to a buffer; the same lot arriving twice in a row merges into one run. */
export function pushRun(
  runs: Run[],
  lot: Lot,
  units: number,
  time: number,
  waitingSince = time,
  gap = 0,
  serial?: Run["serial"],
): Run {
  const tail = runs[runs.length - 1];
  if (!serial && tail && tail.lot === lot) {
    tail.units += units;
    tail.gap += gap;
    tail.waitingSince = Math.min(tail.waitingSince, waitingSince);
    return tail;
  }
  const run: Run = {
    serial,
    lot,
    product: lot.product,
    units,
    enteredAt: time,
    createdAt: lot.createdAt,
    claims: 0,
    waitingSince,
    lost: 0,
    excursion: 0,
    gap,
  };
  runs.push(run);
  return run;
}

function hasWork(stage: Stage, lot: Lot): boolean {
  return (
    stage.buffer.some((r) => r.lot === lot) ||
    stage.room.some((r) => r.lot === lot) ||
    stage.stations.some((s) => s.work?.lot === lot || s.openLot === lot)
  );
}

/** True while some stage before `stage` still holds or works material of the lot. */
export function upstreamOpen(stage: Stage, lot: Lot): boolean {
  for (const ancestor of stage.ancestors) if (hasWork(ancestor, lot)) return true;
  return false;
}

const admits = (stage: Stage, lot: Lot): boolean =>
  !stage.config.products || stage.config.products.includes(lot.product.code);

const freeSpace = (stage: Stage): number =>
  (stage.config.buffer?.capacity ?? 0) - unitsOf(stage.buffer);

/**
 * A consumer that cannot proceed without more of this lot (a short head run below `take`, a rate
 * station waiting for its lot) accepts the chunk past capacity, so a buffer close to `take` never
 * deadlocks its upstream.
 */
function awaitsLot(stage: Stage, lot: Lot): boolean {
  const head = stage.buffer[0];
  if (head?.lot === lot) {
    if (
      stage.config.mode === "batch" &&
      unitsOf(stage.buffer.filter((r) => r.lot === lot)) < stage.config.take - EPS
    )
      return true;
  }
  return stage.stations.some(
    (s) => s.work?.lot === lot && !s.work.run && stage.config.mode === "rate",
  );
}

/**
 * A releasing stage is a quarantine warehouse: it always admits finished output, so the stage
 * before it can never block on a lot that QA is still waiting to receive. Its `capacity` is the
 * planned size, not a limit.
 */
const fits = (stage: Stage, lot: Lot, units: number): boolean =>
  stage.config.release !== undefined ||
  stage.buffer.length === 0 ||
  units <= freeSpace(stage) + EPS ||
  awaitsLot(stage, lot);

/** Downstream stage for output: admits the lot, has room, most free space (ties: declaration order). */
function routeTo(stage: Stage, lot: Lot, units: number): Stage | undefined {
  let best: Stage | undefined;
  for (const candidate of stage.downstream) {
    if (!admits(candidate, lot) || !fits(candidate, lot, units)) continue;
    if (!best || freeSpace(candidate) > freeSpace(best) + EPS) best = candidate;
  }
  return best;
}

/** Hand output units to the next stage (or the dock). False when no stage has room. */
export function deliver(
  from: FlowStation,
  lot: Lot,
  units: number,
  time: number,
  readyAt = time,
  gap = 0,
): boolean {
  const stage = from.stage;
  const target = routeTo(stage, lot, units);
  if (stage.downstream.length > 0 && !target) return false;
  const ledger = ledgerOf(lot, stage);
  ledger.made += units;
  ledger.firstOut ??= time;
  if (target) {
    pushRun(target.buffer, lot, units, time, readyAt, gap, from.work?.serial);
    ledgerOf(lot, target).received += units;
  }
  return true;
}

export const releasable = (stage: Stage, run: Run): boolean =>
  !stage.config.release || run.lot.qa.get(stage.id)?.status === "released";

/** Remove rejected runs from the head of a releasing stage's buffer. */
export function purgeRejected(stage: Stage): boolean {
  let changed = false;
  while (stage.config.release) {
    const head = stage.buffer[0];
    if (head?.lot.qa.get(stage.id)?.status !== "rejected") break;
    stage.buffer.shift();
    ledgerOf(head.lot, stage).rejected += head.units;
    changed = true;
  }
  return changed;
}

/** Charge `units` of the lot's input to the stage as expired: the first station scraps their output. */
function chargeExpiry(stage: Stage, lot: Lot, units: number): void {
  const converted = Math.round(units * ratioOf(stage));
  const ledger = ledgerOf(lot, stage);
  ledger.expired += units;
  ledger.scrapExpired += converted;
  const first = stage.stations[0];
  if (first) first.scrap += converted;
}

/**
 * Scrap runs whose material waited longer than the buffer's expiry, counted from when it was ready
 * upstream. Runs a station is drawing from are exempt.
 */
export function expireRuns(stage: Stage, time: number): boolean {
  const expiry = stage.config.buffer?.expiry_s;
  if (!expiry) return false;
  let changed = false;
  for (let i = stage.buffer.length - 1; i >= 0; i--) {
    const run = stage.buffer[i];
    if (!run || run.claims > 0 || time - run.waitingSince < expiry - EPS) continue;
    stage.buffer.splice(i, 1);
    chargeExpiry(stage, run.lot, run.units);
    changed = true;
  }
  return changed;
}

/** The consumer whose pot life runs out first while output waits for room: every admitting stage must expire. */
function expiringConsumer(stage: Stage, lot: Lot): Stage | undefined {
  let best: Stage | undefined;
  for (const candidate of stage.downstream) {
    if (!admits(candidate, lot)) continue;
    const expiry = candidate.config.buffer?.expiry_s;
    if (!expiry) return undefined;
    if (!best || expiry < (best.config.buffer?.expiry_s ?? Infinity)) best = candidate;
  }
  return best;
}

/** Seconds after `readyAt` at which output waiting for room spoils; undefined when it never does. */
export function pendingExpiry(s: FlowStation, lot: Lot): number | undefined {
  return expiringConsumer(s.stage, lot)?.config.buffer?.expiry_s;
}

/**
 * Output that waited for room past the consumer's pot life is scrapped where it would have arrived:
 * handed over and expired once, so the producer counts it made and the consumer counts it scrapped.
 */
export function expirePending(s: FlowStation, time: number): boolean {
  const w = s.work;
  if (!w || w.pending <= 0) return false;
  const consumer = expiringConsumer(s.stage, w.lot);
  const expiry = consumer?.config.buffer?.expiry_s;
  if (!consumer || !expiry || time - w.readyAt < expiry - EPS) return false;
  const made = ledgerOf(w.lot, s.stage);
  made.made += w.pending;
  made.firstOut ??= time;
  ledgerOf(w.lot, consumer).received += w.pending;
  chargeExpiry(consumer, w.lot, w.pending);
  s.good += w.pending;
  count(s, w.lot, w.pending);
  w.pending = 0;
  return true;
}

/** Add output units to the station's count for the lot; each lot keeps its own total. */
export function count(s: FlowStation, lot: Lot, units: number): void {
  s.counts.set(lot, (s.counts.get(lot) ?? 0) + units);
}

/**
 * Retire the counts of lots that are closed here: the station has no work, no run here or in a room,
 * and nothing upstream. The retired count is the station's last completed lot, even with zero good units.
 */
export function closeCounted(s: FlowStation): boolean {
  let changed = false;
  for (const [lot, n] of s.counts) {
    const stage = s.stage;
    if (
      s.work?.lot === lot ||
      s.openLot === lot ||
      stage.buffer.some((r) => r.lot === lot) ||
      stage.room.some((r) => r.lot === lot) ||
      upstreamOpen(stage, lot)
    )
      continue;
    s.previous = { lot, n };
    s.counts.delete(lot);
    changed = true;
  }
  return changed;
}

/** Start the lab tests of every lot the `after_stage` finished; decide the ones whose review ended. */
export function advanceQa(flow: Flow, time: number): boolean {
  let changed = false;
  for (const stage of flow.stages) {
    const release = stage.config.release;
    const after = release && flow.byId.get(release.after_stage);
    if (!release || !after) continue;
    for (const lot of flow.lots) {
      const qa = lot.qa.get(stage.id);
      if (!qa) {
        if (hasWork(after, lot) || upstreamOpen(after, lot) || !lot.ledger.has(after.id)) continue;
        const rng = qaRng(flow, stage);
        let failed = 0;
        let failedMask = 0;
        for (let i = 0; i < release.tests; i++)
          if ((rng?.next() ?? 1) < release.fail_rate) {
            failed++;
            failedMask += 2 ** i;
          }
        lot.qa.set(stage.id, {
          status: "pending",
          decideAt: time + release.review_s,
          failed,
          failedMask,
          reason: "passed",
        });
        changed = true;
      } else if (qa.status === "pending" && time >= qa.decideAt - EPS) {
        const reason: QaReason =
          qa.failed > 0 ? "test_failed" : lot.flagged ? "cure_excursion" : "passed";
        qa.reason = reason;
        qa.status = reason === "passed" ? "released" : "rejected";
        if (qa.status === "released") stage.released++;
        else stage.rejected++;
        stage.lastDecision = {
          lotId: lot.id,
          status: qa.status,
          reason,
          time,
          failedMask: qa.failedMask,
        };
        changed = true;
      }
    }
  }
  return changed;
}

function qaRng(flow: Flow, stage: Stage) {
  let rng = flow.qaRng.get(stage.id);
  const station = stage.stations[0];
  if (!rng && station) {
    rng = flow.env.fork(station.id, "plant-flow-qa");
    if (rng) flow.qaRng.set(stage.id, rng);
  }
  return rng;
}

/** Stations that clean on a product change: everything but hold rooms, which keep curing, and loading docks, which handle sealed cases. */
const cleans = (stage: Stage): boolean =>
  stage.config.mode !== "hold" && !(stage.config.mode === "rate" && stage.config.trailer);

/**
 * A station about to start a lot of another product than its last cleans first, for the
 * `clean_min` its last lot's schedule entry owes, and that blocks the start. The station's latest
 * lot changes only when work starts, so a lot that expires or goes to a peer during the clean never
 * charges a clean of its own. True when a clean began.
 */
export function startClean(s: FlowStation, next: Placement, time: number): boolean {
  const previous = s.lastProduct;
  const owed = s.lastCleanMin;
  if (
    cleans(s.stage) &&
    !s.cleaned &&
    previous !== undefined &&
    previous !== next.product.code &&
    owed > 0
  ) {
    s.cleanUntil = time + owed * 60;
    s.cleaned = true;
    return true;
  }
  s.lastProduct = next.product.code;
  s.lastCleanMin = next.cleanAfterMin;
  s.cleaned = false;
  return false;
}
