import type { SerialCompletion } from "../../../packages/core/src/line/plant-flow-types.ts";

export const stations = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];
export type ReadNumber = (asset: string, signal: string) => number;

function counts() {
  return { attempted: 0, shipped: 0, scrap: 0 };
}

export function production() {
  const total = counts();
  const byRecipe = new Map<string, ReturnType<typeof counts>>();
  const byShift = new Map<string, ReturnType<typeof counts>>();
  return {
    add(kind: keyof typeof total, recipe: string, shift: string) {
      total[kind]++;
      for (const [map, key] of [
        [byRecipe, recipe],
        [byShift, shift],
      ] as const) {
        const row = map.get(key) ?? counts();
        row[kind]++;
        map.set(key, row);
      }
    },
    report: () => ({
      ...total,
      byRecipe: Object.fromEntries(byRecipe),
      byShift: Object.fromEntries(byShift),
    }),
  };
}

interface Blank {
  readonly id: string;
  readonly recipe: string;
  readonly lot: string;
  readonly started: number;
  previous?: SerialCompletion;
}

export class Ledger {
  readonly active = new Map<number, Blank>();
  readonly counters = new Map(stations.map((id) => [id, { good: 0, scrap: 0 }]));
  readonly total = production();
  daily = production();
  attempted = 0;
  completions = 0;
  firstPack: SerialCompletion | undefined;
  firstScrap: SerialCompletion | undefined;
  runId = "";

  constructor(readonly shifts: readonly string[]) {}

  shiftAt(time: number) {
    const shift = this.shifts[Math.floor((time % 86400) / 28800)];
    if (!shift) throw new Error(`Check the Detroit shift calendar at ${time}s.`);
    return shift;
  }

  start(read: ReadNumber, text: (asset: string, signal: string) => string, second: number) {
    const source = "cnc-op10";
    const seq = read(source, "stock_consumed");
    const remaining = read(source, "stock_remaining");
    if (remaining < 0 || seq + remaining !== read(source, "stock_received"))
      throw new Error(`Reconcile OP10 stock at ${second}s.`);
    if (seq === this.attempted) return;
    const id = text(source, "serial_id");
    const recipe = text(source, "product_code");
    const lot = text(source, "lot_id");
    if (!this.runId) this.runId = text(source, "run_id");
    if (
      !this.runId ||
      !lot ||
      !recipe ||
      seq !== this.attempted + 1 ||
      read(source, "serial_seq") !== seq ||
      id !== `${this.runId}:${seq}`
    )
      throw new Error(`Check source sequence ${seq} and stock consumption at ${second}s.`);
    this.attempted = seq;
    this.active.set(seq, { id, recipe, lot, started: second - 1 });
    const elapsed = read(source, "cycle_progress") * read(source, "cycle_length_s");
    const shift = this.shiftAt(Math.max(second - 1, second - elapsed));
    this.total.add("attempted", recipe, shift);
    this.daily.add("attempted", recipe, shift);
  }

  complete(event: SerialCompletion, second: number) {
    const { station, serialSeq, history, disposition } = event;
    const blank = this.active.get(serialSeq);
    const step = history.at(-1);
    const previous = blank?.previous?.history ?? [];
    const counter = this.counters.get(station);
    if (
      !blank ||
      event.flow !== "detroit" ||
      event.runId !== this.runId ||
      event.serialId !== blank.id ||
      event.productCode !== blank.recipe ||
      event.lotId !== blank.lot ||
      !counter ||
      station !== stations[previous.length] ||
      history.length !== previous.length + 1 ||
      previous.some((prior, i) => !Bun.deepEquals(prior, history[i])) ||
      !step ||
      step.station !== station ||
      step.disposition !== disposition ||
      (step.handedOff === null) !== (disposition === "scrap") ||
      !(
        step.started >= (previous.at(-1)?.handedOff ?? blank.started) &&
        step.finished > step.started &&
        (step.handedOff ?? step.finished) >= step.finished &&
        (step.handedOff ?? step.finished) <= second + 1e-6
      )
    )
      throw new Error(
        `Check duplicate, missing or out-of-order completion ${serialSeq} at ${station}, ${second}s.`,
      );
    counter[disposition]++;
    this.completions++;
    if (disposition === "good" && station !== "robot-pack") {
      blank.previous = event;
      return;
    }
    const kind = disposition === "good" ? "shipped" : "scrap";
    if (kind === "shipped") this.firstPack ??= event;
    else this.firstScrap ??= event;
    const shift = this.shiftAt(step.handedOff ?? step.finished);
    this.total.add(kind, blank.recipe, shift);
    this.daily.add(kind, blank.recipe, shift);
    this.active.delete(serialSeq);
  }

  reconcile(
    read: ReadNumber,
    buffers: readonly { after: string; level: number; capacity: number }[],
    second: number,
  ) {
    let wip = 0;
    let scrap = 0;
    const held = new Set<number>();
    for (const [id, counts] of this.counters) {
      if (counts.good !== read(id, "good_count") || counts.scrap !== read(id, "scrap_count"))
        throw new Error(`Reconcile ${id} events with physical counters at ${second}s.`);
      scrap += counts.scrap;
      const seq = read(id, "serial_seq");
      if (!seq) continue;
      const blank = this.active.get(seq);
      if (!blank || held.has(seq) || stations[blank.previous?.history.length ?? 0] !== id)
        throw new Error(`Check serial ${seq} held at ${id}, ${second}s.`);
      held.add(seq);
      wip++;
    }
    const queued = new Map<string, number>();
    for (const [seq, blank] of this.active) {
      if (held.has(seq)) continue;
      const after = blank.previous?.station;
      if (!after) throw new Error(`Locate blank ${seq} at the source at ${second}s.`);
      queued.set(after, (queued.get(after) ?? 0) + 1);
    }
    for (const { after, level, capacity } of buffers) {
      if (level !== (queued.get(after) ?? 0) || level > capacity)
        throw new Error(`Check the buffer after ${after} at ${second}s.`);
      wip += level;
    }
    if (
      this.active.size !== wip ||
      this.attempted !== read("robot-pack", "good_count") + scrap + wip
    )
      throw new Error(`Reconcile starts, shipped, scrap and WIP at ${second}s.`);
  }
}
