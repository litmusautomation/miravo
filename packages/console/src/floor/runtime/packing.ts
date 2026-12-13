import type { StationReading } from "./feed";
import { ease, smooth } from "./math";

type Vec3 = readonly [number, number, number];

export const TOTE = {
  x: 189.6,
  y: 1.6,
  cols: 3,
  rows: 3,
  layers: 4,
  w: 7,
  d: 10,
  h: 3.6,
  gap: 0.9,
} as const;
export const TOTE_OPEN = { w: 22.8, d: 31.8 } as const;
export const TOTE_RIM = 16;

export interface ToteSlot {
  readonly cx: number;
  readonly cy: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly top: number;
}

export function buildToteSlots(depth: (p: Vec3) => number): ToteSlot[] {
  const slots: ToteSlot[] = [];
  for (let layer = 0; layer < TOTE.layers; layer++) {
    const cells: [number, number][] = [];
    for (let r = 0; r < TOTE.rows; r++)
      for (let c = 0; c < TOTE.cols; c++)
        cells.push([TOTE.x + c * (TOTE.w + TOTE.gap), TOTE.y + r * (TOTE.d + TOTE.gap)]);
    cells.sort((a, b) => depth([a[0], a[1], 0]) - depth([b[0], b[1], 0]));
    for (const [x, y] of cells) {
      const z = 1 + layer * TOTE.h;
      slots.push({ cx: x, cy: y, x: x + TOTE.w / 2, y: y + TOTE.d / 2, z, top: z + TOTE.h });
    }
  }
  return slots;
}

export const slotTip = (slots: readonly ToteSlot[], n: number): Vec3 => {
  const s = slots[Math.min(n, slots.length - 1)];
  if (!s) throw new Error("Tote has no slots. Build them with buildToteSlots() before placing.");
  return [s.x, s.y, s.top];
};

type AmrLegKind = "out" | "away" | "in" | "dock";
export const AMR_LEGS: readonly (readonly [AmrLegKind, readonly [number, number]])[] = [
  ["out", [0, -143]],
  ["out", [60, -143]],
  ["away", [60, -143]],
  ["in", [0, -143]],
  ["dock", [0, 0]],
];
const AWAY_S = 8;

export interface PackingState {
  capacity: number;
  committedParts: number;
  dispatchedTotes: number;
  unstaged: number;
  reserved: number;
  count: number;
  swap: { t: number; pending: boolean };
  lane: { has: boolean; t: number };
  amr: {
    leg: number;
    t: number;
    at: [number, number];
    from: [number, number];
    carrying: boolean;
    trips: number;
  };
  lastScrap: number;
  pusher: { ext: number; until: number };
}

export function createPackingState(capacity: number): PackingState {
  return {
    capacity,
    committedParts: 0,
    dispatchedTotes: -1,
    unstaged: 0,
    reserved: 0,
    count: -1,
    swap: { t: -1, pending: false },
    lane: { has: false, t: -1 },
    amr: { leg: -1, t: 0, at: [0, 0], from: [0, 0], carrying: false, trips: 0 },
    lastScrap: -1,
    pusher: { ext: 0, until: 0 },
  };
}

export function resetPacking(s: PackingState, resetTrip: boolean): void {
  const fresh = createPackingState(s.capacity);
  s.count = fresh.count;
  s.unstaged = 0;
  s.swap.pending = false;
  s.lastScrap = fresh.lastScrap;
  if (resetTrip) {
    s.committedParts = 0;
    s.dispatchedTotes = -1;
    s.reserved = 0;
    Object.assign(s.amr, fresh.amr);
  }
  if (resetTrip || (!s.reserved && s.lane.t < 0)) {
    Object.assign(s.swap, fresh.swap);
    Object.assign(s.lane, fresh.lane);
  }
  Object.assign(s.pusher, fresh.pusher);
}

export const canPlace = (s: PackingState): boolean =>
  s.swap.t < 0 && s.count >= 0 && s.count < s.capacity;

export function placed(s: PackingState): void {
  s.count++;
  if (s.count === s.capacity) {
    s.unstaged++;
    s.swap.pending = true;
  }
}

export function toteFloorZ(s: PackingState, x: number, y: number): number | null {
  if (x > TOTE.x && x < TOTE.x + TOTE_OPEN.w && y > TOTE.y && y < TOTE.y + TOTE_OPEN.d) {
    const layers = Math.floor(Math.max(0, s.count) / (TOTE.cols * TOTE.rows));
    return 1 + Math.min(layers, TOTE.layers) * TOTE.h;
  }
  return null;
}

interface PackingReadings {
  readonly test: StationReading | undefined;
  readonly packer: StationReading | undefined;
  readonly committedParts: number;
  readonly tracked: boolean;
  readonly mobile: boolean;
  readonly running: boolean;
}

export function stepPacking(
  s: PackingState,
  dt: number,
  t: number,
  { test, packer, committedParts, tracked, mobile, running }: PackingReadings,
  still: boolean,
): void {
  s.committedParts = committedParts;
  if (packer && s.count < 0) {
    const loose = Math.max(0, packer.good - committedParts);
    const staged = s.lane.has || s.swap.t >= 0 ? 1 : 0;
    s.unstaged = Math.floor(loose / s.capacity) + Math.max(0, s.reserved - staged);
    s.count = loose % s.capacity;
  }
  if (test) {
    if (s.lastScrap >= 0 && test.scrap > s.lastScrap) s.pusher.until = t + 0.6;
    s.lastScrap = test.scrap;
  }
  const amrMoving = mobile && running;
  const exchange = !s.reserved || mobile;
  const ready = s.unstaged > 0 && (s.swap.pending || s.reserved > 0);
  if (exchange && ready && s.swap.t < 0 && !s.lane.has) {
    s.unstaged--;
    s.swap.pending = false;
    s.swap.t = 0;
    if (s.count >= s.capacity) s.count = 0;
  }
  if (exchange && s.swap.t >= 0) {
    s.swap.t += dt / (still ? 0.01 : 1);
    if (s.swap.t >= 2) {
      s.swap.t = -1;
      s.lane.has = true;
    }
  }
  const pickup = amrMoving && (!tracked || s.reserved > 0);
  if (s.lane.has && s.amr.leg < 0 && !s.amr.carrying && s.lane.t < 0 && pickup) s.lane.t = 0;
  if (s.lane.t >= 0 && amrMoving) {
    s.lane.t += dt / (still ? 0.01 : 1.4);
    if (s.lane.t >= 1) {
      s.lane.t = -1;
      s.lane.has = false;
      s.reserved = Math.max(0, s.reserved - 1);
      s.amr.carrying = true;
      s.amr.leg = 0;
      s.amr.t = 0;
      s.amr.from = [...s.amr.at];
    }
  }
  const amr = s.amr;
  const legDef = amr.leg >= 0 && amrMoving ? AMR_LEGS[amr.leg] : undefined;
  if (legDef) {
    const [kind, to] = legDef;
    const dist = Math.hypot(to[0] - amr.from[0], to[1] - amr.from[1]);
    amr.t += dt / (still ? 0.01 : kind === "away" ? AWAY_S : Math.max(0.6, dist / 16));
    const u = smooth(Math.min(1, amr.t));
    amr.at = [amr.from[0] + (to[0] - amr.from[0]) * u, amr.from[1] + (to[1] - amr.from[1]) * u];
    if (amr.t >= 1) {
      if (kind === "away" && amr.carrying) {
        amr.carrying = false;
        amr.trips++;
      }
      amr.leg = amr.leg + 1 < AMR_LEGS.length ? amr.leg + 1 : -1;
      amr.t = 0;
      amr.from = [...amr.at];
    }
  }
  s.pusher.ext = ease(
    s.pusher.ext,
    t < s.pusher.until ? 24 : 0,
    dt,
    t < s.pusher.until ? 0.06 : 0.22,
    still,
  );
}
