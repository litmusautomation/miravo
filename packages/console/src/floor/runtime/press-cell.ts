import { type BeltState, beltClear, dropOn } from "./belts";
import { ease, smooth } from "./math";

export const RAM_TRAVEL = 42.4;
export const RAM_FULL = 278;
export const PRESSED_H = 3.6;
const STROKE_S = 5.8;
const PUSH = 41;
export const FEED_END = -41;
const OUT = 50.9;
export const TOUCH = 18.9;
const CHUTE: readonly [number, number] = [32, 83];
const TEST_INFEED = 87;
export const MAX_DIE_CREDITS = 3;

const strokeAt = (u: number): number => {
  const a = 1.5 / STROKE_S;
  const p = 2.3 / STROKE_S;
  const d = 4.3 / STROKE_S;
  if (u < a) return 0.85 * smooth(u / a);
  if (u < p) return 0.85 + 0.15 * ((u - a) / (p - a));
  if (u < d) return 1;
  return 1 - smooth((u - d) / (1 - d));
};

export const chuteZ = (x: number): number => -((x - 28) / 56) * 2.6;

const pace = (simSpeed: number): number => Math.min(3, Math.max(1, simSpeed / 3));

export type LoaderPhase = "idle" | "push" | "back";
export type UnloaderPhase = "idle" | "lower" | "push" | "lift" | "back";

export interface DieState {
  has: boolean;
  pressed: boolean;
  done: number;
  good: number;
  h: string | null;
  hit: boolean;
  jolt: number;
}

export interface PressCellState {
  stroke: { t: number };
  ram: number;
  die: DieState;
  loader: { phase: LoaderPhase; t: number; x: number; lead: boolean };
  unloader: { phase: UnloaderPhase; t: number; x: number; z: number };
  chute: { x: number | null; v: number };
  counts: { strokes: number; loads: number; unloads: number };
}

interface PressInputs {
  readonly simSpeed: number;
  readonly phase: number;
  readonly pressGood: number | undefined;
  readonly still: boolean;
}

export function createPressCellState(): PressCellState {
  return {
    stroke: { t: -1 },
    ram: 0,
    die: { has: false, pressed: false, done: 0, good: -1, h: null, hit: false, jolt: 0 },
    loader: { phase: "idle", t: 0, x: 0, lead: false },
    unloader: { phase: "idle", t: 0, x: 0, z: 6 },
    chute: { x: null, v: 0 },
    counts: { strokes: 0, loads: 0, unloads: 0 },
  };
}

export function resetPressCell(s: PressCellState): void {
  Object.assign(s.die, { has: false, done: 0, good: -1 });
  s.chute.x = null;
}

const pressIdle = (s: PressCellState, i: PressInputs): boolean =>
  s.ram < 20 && (i.simSpeed >= 5 ? s.stroke.t < 0 : i.phase === 0 || i.phase === 6);

const upperDieZ = (ram: number): number =>
  70 - (Math.max(0, Math.min(RAM_FULL, ram)) / RAM_FULL) * RAM_TRAVEL;

export function stepPressStroke(s: PressCellState, dt: number, i: PressInputs): void {
  // Following sampled ram_position aliases at speed-ups and never bottoms out; dry timetable cycles with no part on the die keep the ram up.
  if (
    s.stroke.t < 0 &&
    s.die.has &&
    !s.die.pressed &&
    s.loader.phase === "idle" &&
    (i.simSpeed >= 5 || (i.phase >= 1 && i.phase <= 4))
  ) {
    s.stroke.t = 0;
    s.counts.strokes++;
  }
  if (s.stroke.t >= 0) {
    s.stroke.t += dt / Math.max(1.2, STROKE_S / i.simSpeed);
    s.ram = RAM_FULL * strokeAt(Math.min(1, s.stroke.t));
    if (s.stroke.t >= 1) s.stroke.t = -1;
  } else s.ram = ease(s.ram, 0, dt, 0.3, i.still);
}

const timed = (o: { t: number }, s: number, dt: number, i: PressInputs): number => {
  o.t += dt / (i.still ? 0.01 : s / pace(i.simSpeed));
  return smooth(Math.min(1, o.t));
};

export function stepTransfer(
  s: PressCellState,
  dt: number,
  i: PressInputs,
  feed: BeltState,
  test: BeltState,
): void {
  const { die, loader, unloader, chute } = s;
  if (i.pressGood !== undefined) {
    if (die.good >= 0 && i.pressGood > die.good)
      die.done = Math.min(die.done + i.pressGood - die.good, MAX_DIE_CREDITS);
    die.good = i.pressGood;
  }

  const lead = feed.items.find((it) => it.x >= FEED_END - 0.5);
  loader.lead = !!lead;
  if (lead && loader.phase === "idle" && unloader.phase === "idle" && !die.has && pressIdle(s, i)) {
    feed.items.splice(feed.items.indexOf(lead), 1);
    loader.phase = "push";
    loader.t = 0;
  }
  if (loader.phase === "push") {
    loader.x = timed(loader, 1.5, dt, i) * PUSH;
    if (loader.t >= 1) {
      die.has = true;
      die.pressed = false;
      die.h = null;
      s.counts.loads++;
      loader.phase = "back";
      loader.t = 0;
    }
  } else if (loader.phase === "back") {
    loader.x = (1 - timed(loader, 0.9, dt, i)) * PUSH;
    if (loader.t >= 1) {
      loader.phase = "idle";
      loader.t = 0;
    }
  }

  if (
    unloader.phase === "idle" &&
    loader.phase === "idle" &&
    die.has &&
    die.pressed &&
    die.done > 0 &&
    chute.x === null &&
    pressIdle(s, i)
  ) {
    unloader.phase = "lower";
    unloader.t = 0;
  }
  if (unloader.phase === "lower") {
    unloader.z = 6 * (1 - timed(unloader, 0.25, dt, i));
    if (unloader.t >= 1) {
      unloader.phase = "push";
      unloader.t = 0;
      die.has = false;
      die.done--;
      s.counts.unloads++;
    }
  } else if (unloader.phase === "push") {
    unloader.x = timed(unloader, 1.4, dt, i) * OUT;
    if (unloader.t >= 1) {
      unloader.phase = "lift";
      unloader.t = 0;
      chute.x = CHUTE[0];
      chute.v = 0;
    }
  } else if (unloader.phase === "lift") {
    unloader.z = 6 * timed(unloader, 0.2, dt, i);
    if (unloader.t >= 1) {
      unloader.phase = "back";
      unloader.t = 0;
    }
  } else if (unloader.phase === "back") {
    unloader.x = (1 - timed(unloader, 0.9, dt, i)) * OUT;
    if (unloader.t >= 1) {
      unloader.phase = "idle";
      unloader.t = 0;
    }
  }

  if (chute.x !== null) {
    chute.v = Math.min(14, chute.v + 16 * dt);
    chute.x = Math.min(CHUTE[1], chute.x + chute.v * dt);
    if (chute.x >= CHUTE[1]) {
      chute.v = 0;
      if (beltClear(test, TEST_INFEED)) {
        dropOn(test, TEST_INFEED);
        chute.x = null;
      }
    }
  }

  const upper = upperDieZ(s.ram);
  if (die.has) {
    if (loader.phase === "push") die.pressed = false;
    const h = die.pressed ? PRESSED_H : Math.max(PRESSED_H, Math.min(5, upper - 24));
    if (h <= PRESSED_H + 0.15) die.pressed = true;
    const q = h.toFixed(2);
    if (die.h !== q) die.h = q;
    if (upper < 24 + PRESSED_H + 0.3 && !die.hit) {
      die.hit = true;
      die.jolt = 0.22;
    }
    if (upper > 40) die.hit = false;
  }
  die.jolt = Math.max(0, die.jolt - dt);
}
