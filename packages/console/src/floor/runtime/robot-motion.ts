import type { RobotSpec } from "@/floor/kit/types";
import { type BeltState, beltClear, dropOn } from "./belts";
import type { StationReading } from "./feed";
import { clamp01, smooth } from "./math";

export type V3 = readonly [number, number, number];

const up = (p: V3, dz: number): V3 => [p[0], p[1], p[2] + dz];

export interface Leg {
  readonly arc?: V3;
  readonly lift?: number;
  readonly lin?: V3;
  readonly grip?: boolean;
  readonly wait?: "pick" | "place";
  readonly s?: number;
  readonly pause?: number;
  readonly home?: boolean;
}

export interface RobotState {
  readonly id: string;
  tip: V3;
  from: V3;
  step: number;
  t: number;
  holding: boolean;
  grip: number;
  queue: number;
  last: number;
  dirty: boolean;
  moved: number;
  eject: number | undefined;
  nestLast: number;
  onNest: boolean;
}

export interface RobotHooks {
  readonly station: string;
  readonly nest?: string;
  readonly belt?: BeltState;
  pending?(): boolean;
  placeAt?(): V3;
  canPlace?(): boolean;
  onPick?(): void;
  onPlace?(): void;
  floorAt?(x: number, y: number): number | null;
}

export interface RobotMotion {
  readonly spec: RobotSpec;
  readonly hooks: RobotHooks;
  readonly state: RobotState;
  plan: readonly Leg[];
}

interface IkSolution {
  readonly E: V3;
  readonly W: V3;
  readonly n: V3;
  readonly yaw: number;
}

type RobotGeometry = Pick<RobotSpec, "base" | "shoulder" | "L1" | "L2" | "tool">;

export const shoulderOf = (R: Pick<RobotSpec, "base" | "shoulder">): V3 => [
  R.base[0],
  R.base[1],
  R.shoulder,
];

export function solve(R: RobotGeometry, tip: V3): IkSolution {
  const S0 = shoulderOf(R);
  const W: V3 = [tip[0], tip[1], tip[2] + R.tool];
  const dx = W[0] - S0[0];
  const dy = W[1] - S0[1];
  const h = Math.hypot(dx, dy) || 1e-6;
  const v = W[2] - S0[2];
  const u = [dx / h, dy / h];
  const d = Math.min(R.L1 + R.L2 - 0.01, Math.hypot(h, v));
  const phi =
    Math.atan2(v, h) +
    Math.acos(Math.max(-1, Math.min(1, (R.L1 * R.L1 + d * d - R.L2 * R.L2) / (2 * R.L1 * d))));
  const E: V3 = [
    S0[0] + u[0] * R.L1 * Math.cos(phi),
    S0[1] + u[1] * R.L1 * Math.cos(phi),
    S0[2] + R.L1 * Math.sin(phi),
  ];
  return { E, W, n: [-u[1], u[0], 0], yaw: Math.atan2(dy, dx) };
}

type Cyl = readonly [number, number, number];

const cyl3 = (R: Pick<RobotSpec, "base">, p: V3): Cyl => [
  Math.atan2(p[1] - R.base[1], p[0] - R.base[0]),
  Math.hypot(p[0] - R.base[0], p[1] - R.base[1]),
  p[2],
];
const unCyl = (R: Pick<RobotSpec, "base">, [t, r, z]: Cyl): V3 => [
  R.base[0] + Math.cos(t) * r,
  R.base[1] + Math.sin(t) * r,
  z,
];

function mix(R: Pick<RobotSpec, "base">, a: V3, b: V3, u: number, tuck = 0): V3 {
  const A = cyl3(R, a);
  const B = cyl3(R, b);
  let d2 = Math.atan2(Math.sin(B[0] - A[0]), Math.cos(B[0] - A[0]));
  if (tuck) {
    const alt = d2 - Math.sign(d2) * 2 * Math.PI;
    if (Math.sin(A[0] + alt / 2) > Math.sin(A[0] + d2 / 2)) d2 = alt;
  }
  const rr =
    A[1] + (B[1] - A[1]) * u - tuck * Math.sin(Math.PI * u) * Math.min(1, Math.abs(d2) / 1.5);
  return unCyl(R, [A[0] + d2 * u, rr, A[2] + (B[2] - A[2]) * u]);
}

export function arc(
  R: Pick<RobotSpec, "base" | "tuck">,
  a: V3,
  b: V3,
  lift: number,
  s: number,
): V3 {
  const top = Math.max(a[2], b[2]) + lift;
  const h = mix(R, a, b, smooth(clamp01((s - 0.16) / 0.68)), R.tuck);
  const z =
    s < 0.5
      ? a[2] + (top - a[2]) * smooth(clamp01(s / 0.34))
      : top + (b[2] - top) * smooth(clamp01((s - 0.66) / 0.34));
  return [h[0], h[1], z];
}

function buildPlan(R: Pick<RobotSpec, "pick" | "home">, place: V3, placeAt: boolean): Leg[] {
  const hover = up(R.pick, 12);
  return [
    { arc: hover, lift: 4, s: 1.0 },
    { wait: "pick" },
    { lin: R.pick, s: 0.5 },
    { grip: true, s: 0.28 },
    { pause: 0.12 },
    { wait: "place" },
    { arc: place, lift: 12, s: 1.7 },
    { grip: false, s: 0.26 },
    { lin: up(place, placeAt ? 14 : 9), s: 0.32 },
    { arc: R.home, lift: 0, s: 1.1, home: true },
  ];
}

export function createRobotMotion(spec: RobotSpec, hooks: RobotHooks): RobotMotion {
  const place = spec.place ?? hooks.placeAt?.();
  if (!place)
    throw new Error(
      `Robot ${spec.id} has no place point. Give its RobotSpec a 'place' or its hooks a 'placeAt'.`,
    );
  const state: RobotState = {
    id: spec.id,
    tip: spec.home,
    from: spec.home,
    step: -1,
    t: 0,
    holding: false,
    grip: 0,
    queue: 0,
    last: -1,
    dirty: true,
    moved: 0,
    eject: undefined,
    nestLast: -1,
    onNest: false,
  };
  return { spec, hooks, state, plan: buildPlan(spec, place, !!hooks.placeAt) };
}

export function resetRobot(m: RobotMotion): void {
  m.state.queue = 0;
  m.state.last = -1;
  m.state.nestLast = -1;
  m.state.onNest = false;
}

function ready(m: RobotMotion, what: "pick" | "place"): boolean {
  if (what === "pick") return m.hooks.pending?.() ?? true;
  if (m.hooks.canPlace) return m.hooks.canPlace();
  const place = m.spec.place;
  return !m.hooks.belt || !place ? true : beltClear(m.hooks.belt, place[0]);
}

interface RobotReadings {
  readonly own: StationReading | undefined;
  readonly nest: StationReading | undefined;
  readonly halted: boolean;
}

export function stepRobotMotion(
  m: RobotMotion,
  dt: number,
  { own, nest, halted }: RobotReadings,
  still: boolean,
  enabled: boolean,
): void {
  const { spec: R, hooks, state: r } = m;
  if (own) {
    if (r.last >= 0 && own.good > r.last) r.queue = Math.min(2, r.queue + own.good - r.last);
    r.last = own.good;
  }
  if (nest) {
    if (r.nestLast >= 0 && nest.good > r.nestLast) {
      r.eject = 0;
      r.onNest = true;
    }
    r.nestLast = nest.good;
  }
  if (R.nestSel && r.eject !== undefined)
    r.eject = Math.min(1, r.eject + dt / (still ? 0.01 : 0.7));
  if (halted) return;
  if (r.step < 0 && r.queue > 0 && enabled) {
    r.step = 0;
    r.t = 0;
    r.from = r.tip;
    if (hooks.placeAt) m.plan = buildPlan(R, hooks.placeAt(), true);
  }
  if (r.step >= 0) {
    const leg = m.plan[r.step];
    if (!leg)
      throw new Error(
        `Robot ${R.id} stepped past its plan (step ${r.step}). Plans are rebuilt on cycle start.`,
      );
    let done = false;
    if (leg.wait) done = ready(m, leg.wait);
    else {
      r.t += dt / (still ? 0.01 : (leg.s ?? leg.pause ?? 1));
      const u = Math.min(1, r.t);
      if (leg.arc) r.tip = arc(R, r.from, leg.arc, leg.lift ?? 0, u);
      else if (leg.lin) r.tip = mix(R, r.from, leg.lin, smooth(u));
      else if (leg.grip !== undefined) r.grip = leg.grip ? smooth(u) : 1 - smooth(u);
      done = r.t >= 1;
      if (leg.home && r.queue > 0 && u > 0.35) {
        done = true;
        r.step = -1;
      }
    }
    if (done) {
      if (leg.grip === true) {
        r.holding = true;
        r.onNest = false;
        r.queue = Math.max(0, r.queue - 1);
        hooks.onPick?.();
      }
      if (leg.grip === false) {
        r.holding = false;
        if (hooks.onPlace) hooks.onPlace();
        else if (hooks.belt && R.place) dropOn(hooks.belt, R.place[0]);
        r.moved++;
      }
      r.step =
        r.step >= 0 && r.step + 1 < m.plan.length
          ? r.step + 1
          : r.queue > 0 && r.step === -1
            ? 0
            : -1;
      if (r.step === 0 && hooks.placeAt) m.plan = buildPlan(R, hooks.placeAt(), true);
      r.t = 0;
      r.from = r.tip;
    }
    r.dirty = true;
  }
}
