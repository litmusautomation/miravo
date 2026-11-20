import { iso, pathOf } from "./iso";
import {
  add3,
  cross3,
  dot3,
  len3,
  lerp3,
  mul3,
  pointOf,
  radialOf,
  scaleOf,
  stepsFor,
  sub3,
  TAU,
  unit3,
  viewOf,
} from "./lathe-core";
import type { Faded, Frame, Projection, Vec2, Vec3 } from "./types";

export {
  add3,
  cross3,
  dot3,
  frameAlong,
  len3,
  mul3,
  sub3,
  unit3,
} from "./lathe-core";
export { disc, solidOf } from "./lathe-solids";

const at = <T>(list: readonly T[], index: number): T => list[index] as T;

const fadeOf = (value: number, [lo, hi]: readonly [number, number]): number => {
  const t = Math.max(0, Math.min(1, (value - lo) / (hi - lo || 1e-9)));
  return t * t * (3 - 2 * t);
};

interface ArcOptions {
  readonly slope?: number;
  readonly steps?: number;
  readonly least?: number;
  readonly inward?: boolean;
  readonly from?: number;
  readonly to?: number;
  readonly trim?: number;
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function arcOf(
  F: Frame,
  s: number,
  r: number,
  P: Projection,
  {
    slope = 0,
    steps = 0,
    least = 0.02,
    inward = false,
    from = 0,
    to = TAU,
    trim = 0.3,
  }: ArcOptions = {},
): string {
  const V = viewOf(P);
  const aV = dot3(F.a, V);
  const uV = dot3(F.u, V);
  const vV = dot3(F.v, V);
  const flat = Math.hypot(uV, vV);
  const phi = Math.atan2(vV, uV);
  const norm = Math.hypot(1, slope);
  const full = Math.abs(to - from - TAU) < 1e-9;
  let visible: [number, number][];
  if (flat < 1e-9)
    visible = (inward ? (slope * aV) / norm > least : (-slope * aV) / norm > least)
      ? [[phi, phi + TAU]]
      : [];
  else if (inward) {
    const c = (slope * aV - least * norm) / flat;
    visible =
      c <= -1 ? [] : c >= 1 ? [[phi, phi + TAU]] : [[phi + Math.acos(c), phi + TAU - Math.acos(c)]];
  } else {
    const c = (least * norm + slope * aV) / flat;
    visible =
      c >= 1 ? [] : c <= -1 ? [[phi, phi + TAU]] : [[phi - Math.acos(c), phi + Math.acos(c)]];
  }
  const point = (t: number): Vec2 => iso(pointOf(F, s, r, t), P);
  const speed = (t: number): number => {
    const a = point(t - 1e-3);
    const b = point(t + 1e-3);
    return Math.hypot(b[0] - a[0], b[1] - a[1]) / 2e-3;
  };
  const count = (span: number): number =>
    Math.max(
      2,
      Math.ceil(((steps || stepsFor(r, 24, 112)) * span) / TAU),
      Math.ceil((span * r * scaleOf(P)) / 1.5),
    );
  const out: string[] = [];
  for (const [a, b] of visible) {
    if (b - a >= TAU - 1e-9 && full) {
      const n = count(TAU);
      out.push(
        pathOf(
          Array.from({ length: n }, (_, j) => point(from + (j / n) * TAU)),
          true,
        ),
      );
      continue;
    }
    const pieces: [number, number, boolean, boolean][] = full ? [[a, b, true, true]] : [];
    if (!full)
      for (let turn = -2; turn <= 2; turn++) {
        const lo = Math.max(a + turn * TAU, from);
        const hi = Math.min(b + turn * TAU, to);
        if (hi - lo > 1e-6) pieces.push([lo, hi, lo > from + 1e-9, hi < to - 1e-9]);
      }
    for (const [lo, hi, limb0, limb1] of pieces) {
      const span = hi - lo;
      const cut0 = limb0 && trim > 0 ? Math.min(span * 0.25, trim / (speed(lo) || 1)) : 0;
      const cut1 = limb1 && trim > 0 ? Math.min(span * 0.25, trim / (speed(hi) || 1)) : 0;
      const t0 = lo + cut0;
      const t1 = hi - cut1;
      const n = count(t1 - t0);
      out.push(pathOf(Array.from({ length: n + 1 }, (_, j) => point(t0 + ((t1 - t0) * j) / n))));
    }
  }
  return out.join("");
}

interface RibOptions {
  readonly phase?: number;
  readonly twist?: number;
  readonly r1?: number;
  readonly fade: readonly [number, number];
  readonly seams?: boolean | "first" | "last";
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function ribsOf(
  F: Frame,
  s0: number,
  s1: number,
  r: number,
  count: number,
  P: Projection,
  { phase = 0, twist = 0, r1 = r, fade, seams = false }: RibOptions,
): Faded[] {
  const V = viewOf(P);
  const lines: Faded[] = [];
  const slope = (r1 - r) / (s1 - s0 || 1);
  for (let index = 0; index < count; index++) {
    const t = phase + (index / count) * TAU;
    const radial = radialOf(F, t + twist / 2);
    const normal = unit3([
      radial[0] - slope * F.a[0],
      radial[1] - slope * F.a[1],
      radial[2] - slope * F.a[2],
    ]);
    const facing = dot3(normal, V);
    const d = pathOf([iso(pointOf(F, s0, r, t), P), iso(pointOf(F, s1, r1, t + twist), P)]);
    const alpha = fadeOf(facing, fade);
    if (alpha > 0.02) lines.push({ d, alpha });
  }
  const ends = seams
    ? [
        seams === "last" ? "" : arcOf(F, s0, r, P, { slope }),
        seams === "first" ? "" : arcOf(F, s1, r1, P, { slope }),
      ].filter(Boolean)
    : [];
  return [...lines, ...ends.map((d) => ({ d, alpha: 1 }))];
}

interface DotOptions {
  readonly phase?: number;
  readonly slope?: number;
  readonly least?: number;
  readonly all?: boolean;
  readonly fade?: readonly [number, number] | null;
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function dotsOf(
  F: Frame,
  s: number,
  r: number,
  count: number,
  P: Projection,
  { phase = 0, slope = 0, least = 0.08, all = false, fade = null }: DotOptions = {},
): (readonly [number, number] | readonly [number, number, number])[] {
  const V = viewOf(P);
  const out: (readonly [number, number] | readonly [number, number, number])[] = [];
  for (let index = 0; index < count; index++) {
    const t = phase + (index / count) * TAU;
    let alpha = 1;
    if (!all) {
      const radial = radialOf(F, t);
      const normal = unit3([
        radial[0] - slope * F.a[0],
        radial[1] - slope * F.a[1],
        radial[2] - slope * F.a[2],
      ]);
      const facing = dot3(normal, V);
      if (fade) alpha = fadeOf(facing, fade);
      else if (facing < least) continue;
      if (alpha <= 0.02) continue;
    }
    const [x, y] = iso(pointOf(F, s, r, t), P);
    out.push(alpha < 1 ? [x, y, alpha] : [x, y]);
  }
  return out;
}

interface FilletOptions {
  readonly P?: Projection | null;
  readonly tube?: number;
  readonly margin?: number;
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function fillet(
  points: readonly Vec3[],
  radius: number,
  perArc = 7,
  { P = null, tube = 0, margin = 1.3 }: FilletOptions = {},
): Vec3[] {
  if (points.length < 3) return points.map((p): Vec3 => [p[0], p[1], p[2]]);
  const V = P && tube ? viewOf(P) : null;
  const copy = (p: Vec3): Vec3 => [p[0], p[1], p[2]];
  const out: Vec3[] = [copy(at(points, 0))];
  for (let index = 1; index < points.length - 1; index++) {
    const prev = at(points, index - 1);
    const here = at(points, index);
    const next = at(points, index + 1);
    const into = unit3(sub3(here, prev));
    const outOf = unit3(sub3(next, here));
    const cosTurn = Math.max(-1, Math.min(1, dot3(into, outOf)));
    const turn = Math.acos(cosTurn);
    if (turn < 1e-3) {
      out.push(copy(here));
      continue;
    }
    const room = Math.min(len3(sub3(here, prev)), len3(sub3(next, here))) * 0.48;
    const facing = V ? Math.abs(dot3(unit3(cross3(into, outOf)), V)) : 1;
    const bend = V
      ? Math.max(radius, (margin * tube) / (0.7 * Math.max(0.05, facing) ** 2))
      : radius;
    const cut = Math.min(bend * Math.tan(turn / 2), room);
    const a = sub3(here, mul3(into, cut));
    const b = add3(here, mul3(outOf, cut));
    const count = Math.max(2, Math.ceil((perArc * turn) / (Math.PI / 2)));
    for (let step = 0; step <= count; step++) {
      const t = step / count;
      out.push(lerp3(lerp3(a, here, t), lerp3(here, b, t), t));
    }
  }
  out.push(copy(at(points, points.length - 1)));
  return out;
}

export function resample(points: readonly Vec3[], spacing: number): Vec3[] {
  const lengths = [0];
  for (let index = 1; index < points.length; index++)
    lengths.push(at(lengths, index - 1) + len3(sub3(at(points, index), at(points, index - 1))));
  const total = at(lengths, lengths.length - 1);
  const count = Math.max(1, Math.round(total / spacing));
  const out: Vec3[] = [];
  let seg = 1;
  for (let step = 0; step <= count; step++) {
    const pos = (total * step) / count;
    while (seg < points.length - 1 && at(lengths, seg) < pos) seg++;
    const a = at(points, seg - 1);
    const b = at(points, seg);
    const span = at(lengths, seg) - at(lengths, seg - 1) || 1;
    out.push(lerp3(a, b, Math.min(1, Math.max(0, (pos - at(lengths, seg - 1)) / span))));
  }
  return out;
}

export function pathLength(points: readonly Vec3[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index++)
    total += len3(sub3(at(points, index), at(points, index - 1)));
  return total;
}

export function cut(points: readonly Vec3[], from: number, to: number): Vec3[] {
  const out: Vec3[] = [];
  let walked = 0;
  for (let index = 1; index < points.length; index++) {
    const a = at(points, index - 1);
    const b = at(points, index);
    const length = len3(sub3(b, a));
    const start = walked;
    const end = walked + length;
    if (end >= from && start <= to) {
      const t0 = Math.max(0, (from - start) / (length || 1));
      const t1 = Math.min(1, (to - start) / (length || 1));
      if (!out.length) out.push(lerp3(a, b, t0));
      out.push(lerp3(a, b, t1));
    }
    walked = end;
  }
  return out;
}

export const pointAlong = (points: readonly Vec3[], pos: number): Vec3 =>
  cut(points, pos, pos + 0.01)[0] ?? at(points, points.length - 1);

export { scaleOf, viewOf } from "./lathe-core";
