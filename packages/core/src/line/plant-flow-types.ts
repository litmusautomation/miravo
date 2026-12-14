import type { PlantFlow, PlantProduct, PlantStage, SeededRNG } from "@miravo/shared";
import type { Shifts } from "./calendar.ts";
import type { StationState } from "./members.ts";

export const EPS = 1e-9;

/** Per-lot, per-stage unit ledger. Input units unless named otherwise. */
export interface StageLedger {
  received: number;
  seeded: number;
  taken: number;
  expired: number;
  rejected: number;
  /** Output units delivered downstream (or to the dock). */
  made: number;
  /** Output units scrapped by cycles, and by expiry (converted to output units). */
  scrapCycle: number;
  scrapExpired: number;
  /** Simulation time the lot first entered work or the hold room here, and first left. */
  firstIn: number | undefined;
  firstOut: number | undefined;
}

/** One lot's lab tests for one releasing stage; absent until the tests start. */
export interface Qa {
  status: "pending" | "released" | "rejected";
  decideAt: number;
  failed: number;
  /** Bit i is set when lab test i + 1 failed. */
  failedMask: number;
  /** Why the lot was rejected: a failed test, or a cure excursion flagged in a hold room. */
  reason: QaReason;
}

export type QaReason = "passed" | "test_failed" | "cure_excursion";

/** The last release decision of a stage with `release`, kept after its lot leaves the queue. */
export interface Decision {
  readonly lotId: string;
  readonly status: "released" | "rejected";
  readonly reason: QaReason;
  readonly time: number;
  readonly failedMask: number;
}

export interface Lot {
  readonly id: string;
  readonly seq: number;
  readonly product: PlantProduct;
  readonly createdAt: number;
  /** Minutes of sanitation a station owes after working this lot, before a lot of another product. */
  readonly cleanAfterMin: number;
  /** Units the source created for the lot, or seeded stock's first placement. */
  created: number;
  readonly qa: Map<string, Qa>;
  readonly ledger: Map<string, StageLedger>;
  /** A hold room lost cure control for longer than its limit while the lot was inside. */
  flagged: boolean;
}

export interface Reading {
  readonly attempt: 1 | 2;
  readonly time: number;
  readonly measured: number;
  readonly decision: "accept" | "reject" | "recheck";
}

export interface Inspection {
  readonly unit: "mm";
  readonly lower: number;
  readonly upper: number;
  readonly readings: readonly Reading[];
}

interface SerialStep {
  readonly machining?: { readonly wearMember: string; readonly wearPct: number };
  readonly inspection?: Inspection;
  readonly station: string;
  readonly started: number;
  readonly finished: number;
  readonly disposition: "good" | "scrap";
  readonly handedOff: number | null;
}

export interface Serial {
  readonly serialId: string;
  readonly serialSeq: number;
  history: readonly SerialStep[];
}

/** One station outcome, with simulation times in seconds from the start of the simulation. */
export interface SerialCompletion extends Readonly<Serial> {
  /** Evaluation only. Non-enumerable so serialized observations omit physical truth. */
  readonly trueDimensionMm?: number;
  readonly flow: string;
  readonly runId: string;
  readonly station: string;
  readonly disposition: "good" | "scrap";
  readonly lotId: string;
  readonly lotSeq: number;
  readonly productCode: string;
  readonly productId: number;
}

/** A FIFO run of one lot in a buffer or hold. */
export interface Run {
  readonly serial?: Serial | undefined;
  readonly lot: Lot;
  readonly product: PlantProduct;
  units: number;
  enteredAt: number;
  readonly createdAt: number;
  claims: number;
  /** When the material was ready, before any wait for room downstream; pot life counts from here. */
  waitingSince: number;
  /** Hold room: seconds spent out of cure control; qualifying cure is `time - enteredAt - lost`. */
  lost: number;
  /** Hold room: seconds the current uninterrupted loss of cure control has lasted. */
  excursion: number;
  /** Output units short of full packs inside the run (a short last carton of 6 of 12 pouches is 0.5); consumed with the run's last unit. */
  gap: number;
}

export interface Effects {
  derate: number;
  scrap: number;
  stop: string;
}

/** Work a station holds: one batch cycle, one lot being run, or one lot being created. */
export interface Work {
  serial?: Serial;
  machining?: NonNullable<SerialStep["machining"]>;
  inspection?: Inspection;
  readonly lot: Lot;
  /** Input units this work took (batch) or has consumed so far (rate). */
  taken: number;
  /** Batch: output units the cycle emits. Rate source: lot size. */
  planned: number;
  /** Output units made so far for this work (rate), including scrapped ones. */
  outWhole: number;
  /** Fractional output accumulated towards the next whole unit (rate). */
  acc: number;
  /** Good output units waiting for downstream room. */
  pending: number;
  /** Rate: the head run being consumed. */
  run: Run | undefined;
  /** Rate: the lot is closed and its fractional output was rounded into whole units. */
  flushed: boolean;
  /** When the cycle's output was ready (batch) or the pending unit was made (rate). */
  readyAt: number;
  /** Batch: input units short of full packs among the runs this cycle consumed whole (the lot's last, short upstream pack). */
  inputGap: number;
}

export interface FlowStation {
  readonly id: string;
  readonly stage: Stage;
  state: StationState;
  reason: string;
  readonly times: Map<StationState, number>;
  scheduled: number;
  good: number;
  scrap: number;
  actual: number;
  phase: "idle" | "cycle" | "out";
  work: Work | undefined;
  openLot?: Lot | undefined;
  lastSerial?: SerialCompletion;
  lastHistory?: string;
  lastInspection?: { serialSeq: number; result: Inspection };
  dimensionRng?: SeededRNG | undefined;
  progress: number;
  started: number;
  factor: number;
  /** Product of the last lot this station started; undefined before its first. */
  lastProduct: string | undefined;
  /** Sanitation minutes owed after the station's last lot, when the next one is another product. */
  lastCleanMin: number;
  /** The clean owed after `lastProduct` has begun; no further clean until work starts. */
  cleaned: boolean;
  cleanUntil: number;
  effects: Effects;
  cycleRng: SeededRNG | undefined;
  minorStop?: { interval(): number; duration(): number; remaining: number; until: number };
  /** Output units this station emitted per open lot, across cycles. */
  readonly counts: Map<Lot, number>;
  /** The lot this station closed last, with its count. */
  previous: { lot: Lot | undefined; n: number };
  /** Hold room: a cure-control fault is active or the room is stopped. */
  uncontrolled: boolean;
  /** Loading dock: the trailer being loaded and the cases shipped to each destination. */
  shipping: Shipping;
  /** Batch: cycles completed with fewer than `take` input units, since boot or reset. */
  shortCycles: number;
}

export interface Shipping {
  /** Index of the trailer being loaded, counted from the flow's start; -1 before the first. */
  trailer: number;
  destination: number;
  readonly totals: number[];
  rng: SeededRNG | undefined;
}

export interface Stage {
  readonly tracked: boolean;
  readonly stock:
    | {
        readonly transferSeconds: number;
        readonly lotSize: number;
        received: number;
        consumed: number;
        refillAt: number;
      }
    | undefined;
  readonly config: PlantStage;
  readonly id: string;
  readonly stations: FlowStation[];
  readonly upstream: Stage[];
  readonly downstream: Stage[];
  readonly ancestors: Set<Stage>;
  readonly buffer: Run[];
  /** Hold room, oldest first. */
  readonly room: Run[];
  released: number;
  rejected: number;
  lastDecision: Decision | undefined;
}

export interface FlowEnv {
  admit(flow: Flow, quantity: number): boolean;
  completed(event: SerialCompletion): void;
  readNumber(id: string, member: string): number | undefined;
  resetMembers(id: string, names: readonly string[], time: number): void;
  effectsOf(stationId: string, baseScrap: number): Effects;
  manualStop(stationId: string): boolean;
  hasAsset(stationId: string): boolean;
  rng(stationId: string): SeededRNG | undefined;
  fork(stationId: string, label: string): SeededRNG | undefined;
  /** True while any of the named faults is active on the station's asset. */
  hasFault(stationId: string, names: readonly string[]): boolean;
  /** True while the station's asset reads the member as on (true, or a number above 0.5); an unreadable member counts as on. */
  isOn(stationId: string, member: string): boolean;
}

export interface Flow {
  readonly name: string;
  readonly config: PlantFlow;
  runId: string;
  readonly shifts: Shifts;
  /** Topological order, source first. */
  readonly stages: Stage[];
  readonly byId: Map<string, Stage>;
  readonly products: Map<string, PlantProduct>;
  /** Recent lots, oldest first; the ledger of a lot lives as long as it is listed. */
  readonly lots: Lot[];
  readonly env: FlowEnv;
  nextSeq: number;
  /** Simulated time the flow was built; trailer cycles count from here. */
  readonly epoch: number;
  /** Lots the source created since boot (seeded stock excluded). */
  sourceLots: number;
  cursor: { entry: number; done: number };
  qaRng: Map<string, SeededRNG>;
}

export const unitsOf = (runs: readonly Run[]): number => runs.reduce((n, r) => n + r.units, 0);

/** Seconds of qualifying cure a run in a hold room has accrued at `time`. */
export const curedS = (run: Run, time: number): number => time - run.enteredAt - run.lost;

export const isSource = (stage: Stage): boolean => stage.upstream.length === 0;

/** Units of this stage's input that one output unit comes from: emit / take, as output per input. */
export const ratioOf = (stage: Stage): number => stage.config.emit / stage.config.take;

export function stationsOf(flow: Flow): FlowStation[] {
  return flow.stages.flatMap((s) => s.stations);
}

export function setState(s: FlowStation, state: StationState, reason: string): void {
  s.state = state;
  s.reason = reason;
}
