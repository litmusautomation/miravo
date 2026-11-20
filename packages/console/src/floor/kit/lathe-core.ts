import { cameraOf } from "./iso";
import type { Frame, Projection, Vec2, Vec3 } from "./types";

export const TAU = Math.PI * 2;
const LIGHT_UP = 1.2;
export const BANDS: readonly number[] = [0, 0.2, 0.42, 0.62];

export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit3 = (a: Vec3): Vec3 => {
  const length = len3(a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export function viewOf(P: Projection): Vec3 {
  const { sinA, cosA, sinE, cosE } = cameraOf(P);
  return [cosA * cosE, sinA * cosE, sinE];
}

export function lightOf(P: Projection): Vec3 {
  const { sinA, cosA } = cameraOf(P);
  return unit3([-sinA, cosA, LIGHT_UP]);
}

export const scaleOf = (P: Projection): number => cameraOf(P).k;

export function bandOf(score: number): number {
  let tone = 0;
  while (tone < BANDS.length && score >= (BANDS[tone] as number)) tone++;
  return tone;
}

export function frameAlong(o: Vec3, a: Vec3): Frame {
  const axis = unit3(a);
  const helper: Vec3 = Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const u = unit3(cross3(helper, axis));
  const v = cross3(axis, u);
  return { o, a: axis, u, v };
}

export function pointOf(F: Frame, s: number, r: number, angle: number): Vec3 {
  const c = Math.cos(angle);
  const n = Math.sin(angle);
  return [
    F.o[0] + F.a[0] * s + r * (c * F.u[0] + n * F.v[0]),
    F.o[1] + F.a[1] * s + r * (c * F.u[1] + n * F.v[1]),
    F.o[2] + F.a[2] * s + r * (c * F.u[2] + n * F.v[2]),
  ];
}

export const radialOf = (F: Frame, angle: number): Vec3 => {
  const c = Math.cos(angle);
  const n = Math.sin(angle);
  return [c * F.u[0] + n * F.v[0], c * F.u[1] + n * F.v[1], c * F.u[2] + n * F.v[2]];
};

export const angleToward = (F: Frame, direction: Vec3): number =>
  Math.atan2(dot3(direction, F.v), dot3(direction, F.u));

interface Tagged {
  readonly p: Vec2;
}

export function hullTagged<T extends Tagged>(points: readonly T[]): T[] {
  const sorted = [...points].sort((a, b) => a.p[0] - b.p[0] || a.p[1] - b.p[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: T, a: T, b: T) =>
    (a.p[0] - o.p[0]) * (b.p[1] - o.p[1]) - (a.p[1] - o.p[1]) * (b.p[0] - o.p[0]);
  const lower: T[] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as T, lower[lower.length - 1] as T, point) <= 1e-9
    )
      lower.pop();
    lower.push(point);
  }
  const upper: T[] = [];
  for (let index = sorted.length - 1; index >= 0; index--) {
    const point = sorted[index] as T;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as T, upper[upper.length - 1] as T, point) <= 1e-9
    )
      upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

export const hullOf = (points: readonly Vec2[]): Vec2[] =>
  hullTagged(points.map((p) => ({ p }))).map(({ p }) => p);

interface Group {
  key: number | null;
  readonly run: number[];
}

export function groupsOf(keys: readonly (number | null)[]): { key: number; run: number[] }[] {
  const count = keys.length;
  const out: { key: number; run: number[] }[] = [];
  const start = keys.findIndex((key, index) => key !== keys[(index + count - 1) % count]);
  if (start < 0) {
    const only = keys[0];
    if (only !== null && only !== undefined)
      out.push({ key: only, run: Array.from({ length: count + 1 }, (_, index) => index % count) });
    return out;
  }
  let current: Group | null = null;
  const keep = (group: Group | null) => {
    if (group && group.key !== null) out.push({ key: group.key, run: group.run });
  };
  for (let step = 0; step < count; step++) {
    const index = (start + step) % count;
    const key = keys[index] ?? null;
    if (current && current.key === key) {
      current.run.push((index + 1) % count);
      continue;
    }
    keep(current);
    current = { key, run: [index, (index + 1) % count] };
  }
  keep(current);
  return out;
}

export const stepsFor = (radius: number, least = 16, most = 112, scale = 0): number =>
  Math.max(
    least,
    Math.min(
      most,
      scale ? Math.ceil((TAU * radius * scale) / 3) : Math.round((radius * 1.3) / 4) * 4,
    ),
  );

const signedArea = (points: readonly Vec2[]): number =>
  points.reduce((sum, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length] as Vec2;
    return sum + x * ny - nx * y;
  }, 0);

export const oriented = (points: readonly Vec2[]): Vec2[] =>
  signedArea(points) < 0 ? [...points].reverse() : [...points];

export type MeridianPoint = readonly [number, number, number?];
