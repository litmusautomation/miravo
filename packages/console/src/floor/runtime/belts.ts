import type { StationReading } from "./feed";
import { ease } from "./math";

export const GAP = 9.5;
export const PUSH_X = 162;
export const EYE_AT = 129;
export const PITCH = 6;
export const TEST_STOP = 176.8;

export function rejectOffset(push: number) {
  return Math.min(1, Math.max(0, (push - 0.3) / 0.7) * 1.6) * 24;
}

export interface BeltItem {
  x: number;
  push: number;
  out: boolean;
  x0?: number;
}

export interface BeltGeom {
  readonly id: string;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly z: number;
}

export interface BeltState extends BeltGeom {
  readonly station: string | null;
  phase: number;
  speed: number;
  items: BeltItem[];
  good: number;
  scrap: number;
  starved: number;
}

export function createBelt(
  geom: BeltGeom,
  ids: { readonly wash?: string; readonly test: string },
): BeltState {
  const station = geom.id === "wash" ? (ids.wash ?? null) : geom.id === "test" ? ids.test : null;
  return { ...geom, station, phase: 0, speed: 0, items: [], good: -1, scrap: -1, starved: 0 };
}

export const beltClear = (b: BeltState, x: number): boolean =>
  !b.items.some((i) => !i.push && Math.abs(i.x - x) < GAP);

export const beltOf = (belts: readonly BeltState[], id: string): BeltState | undefined =>
  belts.find((b) => b.id === id);

export const dropOn = (b: BeltState, x: number): void => {
  b.items.push({ x, push: 0, out: false });
};

function stepBelt(
  b: BeltState,
  dt: number,
  st: StationReading | undefined,
  feedBelt: BeltState | undefined,
  still: boolean,
  pace: number,
): void {
  const run = b.id === "feed" ? b.items.some((i) => i.x < b.x1 - 6.5) : st?.state === "running";
  b.speed = ease(b.speed, run ? 7 * pace : 0, dt, 0.4, still);
  b.phase = (b.phase + b.speed * dt) % PITCH;
  if (st) {
    b.starved = st.state === "starved" ? b.starved + dt : 0;
    if (b.starved > 3) for (const i of b.items) if (!i.push) i.out = true;
    if (b.good >= 0 && st.good > b.good) {
      for (let n = st.good - b.good; n > 0; n--) {
        const lead = b.items.filter((i) => !i.out && !i.push).sort((p, q) => q.x - p.x)[0];
        if (lead) lead.out = true;
      }
    }
    if (b.scrap >= 0 && st.scrap > b.scrap) {
      const it = b.items
        .filter((i) => !i.out && !i.push)
        .sort((p, q) => Math.abs(p.x - PUSH_X) - Math.abs(q.x - PUSH_X))[0];
      if (it) {
        it.push = 1e-3;
        it.x0 = it.x;
      }
    }
    b.good = st.good;
    b.scrap = st.scrap;
  }
  const end = b.id === "test" ? TEST_STOP : b.x1 - 6;
  const feedFull = b.id === "wash" && feedBelt !== undefined && !beltClear(feedBelt, b.x1 + 3);
  let limit = end;
  let outLimit = feedFull ? b.x1 + 2.9 : Infinity;
  for (const it of [...b.items].sort((p, q) => q.x - p.x)) {
    if (it.push) {
      it.push += dt / 1.1;
      it.x = (it.x0 ?? it.x) + (PUSH_X - (it.x0 ?? it.x)) * Math.min(1, it.push * 3);
      continue;
    }
    if (it.out) {
      if (b.id === "test") it.x = Math.min(it.x + Math.max(b.speed, 5) * dt, limit, TEST_STOP);
      else it.x = Math.max(it.x, Math.min(it.x + Math.max(b.speed, 5) * dt, outLimit));
      limit = outLimit = it.x - GAP;
      continue;
    }
    it.x = Math.min(it.x + b.speed * dt, limit);
    limit = outLimit = it.x - GAP;
  }
  if (b.id === "wash" && feedBelt)
    for (const i of b.items)
      if (!i.push && i.x >= b.x1 + 3) feedBelt.items.push({ x: i.x, push: 0, out: false });
  b.items = b.items.filter((i) => (i.push ? i.push < 1 : i.x < b.x1 + 3));
}

export function stepBelts(
  belts: readonly BeltState[],
  dt: number,
  stationOf: (id: string) => StationReading | undefined,
  still: boolean,
  paceOf: (id: string) => number,
): void {
  const feed = beltOf(belts, "feed");
  for (const b of belts)
    stepBelt(
      b,
      dt,
      b.station ? stationOf(b.station) : undefined,
      feed,
      still,
      b.station ? paceOf(b.station) : 1,
    );
}

export function countJump(
  prev: ReadonlyMap<string, StationReading>,
  next: ReadonlyMap<string, StationReading>,
): boolean {
  for (const [id, st] of next) {
    const was = prev.get(id);
    if (was && st.good + st.scrap - was.good - was.scrap > 2) return true;
  }
  return false;
}
