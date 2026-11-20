import { iso, pathOf } from "./iso";
import {
  add3,
  angleToward,
  bandOf,
  dot3,
  groupsOf,
  hullOf,
  hullTagged,
  lightOf,
  type MeridianPoint,
  mul3,
  oriented,
  pointOf,
  scaleOf,
  stepsFor,
  sub3,
  TAU,
  viewOf,
} from "./lathe-core";
import { curved, curveRuns, smoothRows } from "./lathe-smooth";
import type { Frame, Projection, SolidPaths, Vec2, Vec3 } from "./types";

type Meridian = readonly MeridianPoint[];

const at = <T>(list: readonly T[], index: number): T => list[index] as T;
const wrapAngle = (angle: number): number => ((angle % TAU) + TAU) % TAU;
const widest = (meridian: Meridian): number => Math.max(...meridian.map(([, r]) => r));
const softOf = (meridian: Meridian): boolean => meridian.some((point) => Boolean(point[2]));

function sideOf(meridian: Meridian): MeridianPoint[] | null {
  const m = meridian.length;
  const first = at(meridian, 0)[1] <= 1e-9 ? 1 : 0;
  const last = at(meridian, m - 1)[1] <= 1e-9 ? m - 2 : m - 1;
  const side = meridian.slice(first, last + 1);
  for (let index = 1; index < side.length; index++)
    if (at(side, index)[0] - at(side, index - 1)[0] <= 1e-9) return null;
  return side.length >= 3 ? side : null;
}

function silhouettePoints(
  profile: Meridian,
  F: Frame,
  P: Projection,
  samples: number,
): [Vec3[], Vec3[]] {
  const V = viewOf(P);
  const aV = dot3(F.a, V);
  const uV = dot3(F.u, V);
  const vV = dot3(F.v, V);
  const facing = Math.atan2(vV, uV);
  const flat = Math.hypot(uV, vV) || 1e-9;
  const s0 = at(profile, 0)[0];
  const s1 = at(profile, profile.length - 1)[0];
  const radiusAt = (s: number): number => {
    let index = 1;
    while (index < profile.length - 1 && at(profile, index)[0] < s) index++;
    const [sa, ra] = at(profile, index - 1);
    const [sb, rb] = at(profile, index);
    return ra + ((rb - ra) * (s - sa)) / (sb - sa || 1);
  };
  const side = (sign: number): Vec3[] => {
    const points: Vec3[] = [];
    for (let step = 0; step <= samples; step++) {
      const s = s0 + ((s1 - s0) * step) / samples;
      const h = (s1 - s0) / samples / 2 || 0.01;
      const slope =
        (radiusAt(Math.min(s1, s + h)) - radiusAt(Math.max(s0, s - h))) /
        (Math.min(s1, s + h) - Math.max(s0, s - h) || 1);
      const c = (slope * aV) / flat;
      if (Math.abs(c) > 1) continue;
      points.push(pointOf(F, s, radiusAt(s), facing + sign * Math.acos(c)));
    }
    return points;
  };
  return [side(1), side(-1)];
}

interface Surface {
  readonly fill: string;
  readonly outline: string;
  readonly gap: number;
}

function surfaceOf(side: Meridian, F: Frame, P: Projection): Surface | null {
  const samples = 96;
  const V = viewOf(P);
  const aV = dot3(F.a, V);
  const facing = Math.atan2(dot3(F.v, V), dot3(F.u, V));
  const [left, right] = silhouettePoints(side, F, P, samples);
  if (left.length <= samples || right.length <= samples) return null;
  const s0 = at(side, 0)[0];
  const s1 = at(side, side.length - 1)[0];
  const angleOf = (point: Vec3): number =>
    angleToward(F, sub3(point, add3(F.o, mul3(F.a, dot3(sub3(point, F.o), F.a)))));
  const arc = (s: number, r: number, from: number, to: number, through: number): Vec2[] => {
    let sweep = wrapAngle(to - from);
    if (wrapAngle(through - from) > sweep) sweep -= TAU;
    const count = Math.max(
      4,
      Math.ceil(Math.abs(sweep) / (TAU / 96)),
      Math.ceil((Math.abs(sweep) * r * scaleOf(P)) / 1.5),
    );
    return Array.from({ length: count + 1 }, (_, index) =>
      iso(pointOf(F, s, r, from + (sweep * index) / count), P),
    );
  };
  const r0 = at(side, 0)[1];
  const r1 = at(side, side.length - 1)[1];
  const bottom = -aV > 0 ? facing + Math.PI : facing;
  const top = aV > 0 ? facing + Math.PI : facing;
  const L = left.map((point) => iso(point, P));
  const R = right.map((point) => iso(point, P));
  const topArc = arc(
    s1,
    r1,
    angleOf(at(left, left.length - 1)),
    angleOf(at(right, right.length - 1)),
    top,
  );
  const bottomArc = arc(s0, r0, angleOf(at(right, 0)), angleOf(at(left, 0)), bottom);
  const fill = pathOf([...L, ...topArc, ...[...R].reverse(), ...bottomArc], true);
  const outline = [pathOf(L), pathOf(R), pathOf(topArc), pathOf(bottomArc)].join("");
  const hull = hullOf([
    ...arc(s0, r0, 0, TAU - 1e-6, Math.PI),
    ...arc(s1, r1, 0, TAU - 1e-6, Math.PI),
    ...L,
    ...R,
  ]);
  let gap = 0;
  for (const p of [...L, ...R]) {
    let best = Number.POSITIVE_INFINITY;
    for (let index = 0; index < hull.length; index++) {
      const a = at(hull, index);
      const b = at(hull, (index + 1) % hull.length);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = Math.max(
        0,
        Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)),
      );
      best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
    }
    gap = Math.max(gap, best);
  }
  return { fill, outline, gap };
}

function outlineOf(meridian: Meridian, F: Frame, P: Projection, steps: number, smooth: boolean) {
  const curves = smooth ? curveRuns(meridian) : null;
  const shape = curves?.some(Boolean) ? curved(meridian, P, curves) : meridian;
  const side = sideOf(shape);
  const surface = side ? surfaceOf(side, F, P) : null;
  if (surface && surface.gap > 0.5) return { fill: surface.fill, outline: surface.outline };
  const around = Math.min(
    320,
    Math.max(steps, Math.ceil((TAU * widest(shape) * scaleOf(P)) / 1.5)),
  );
  const tagged: { p: Vec2 }[] = [];
  for (const [s, r] of shape)
    for (let j = 0; j < around; j++)
      tagged.push({ p: iso(pointOf(F, s, r, (j / around) * TAU), P) });
  const hull = pathOf(
    hullTagged(tagged).map(({ p }) => p),
    true,
  );
  return { fill: hull, outline: hull };
}

function lathe(
  meridian: Meridian,
  F: Frame,
  P: Projection,
  steps = stepsFor(widest(meridian), 32, 160, scaleOf(P)),
): SolidPaths {
  const smooth = softOf(meridian);
  const V = viewOf(P);
  const L = lightOf(P);
  const aV = dot3(F.a, V);
  const uV = dot3(F.u, V);
  const vV = dot3(F.v, V);
  const aL = dot3(F.a, L);
  const uL = dot3(F.u, L);
  const vL = dot3(F.v, L);
  const n = steps;
  const m = meridian.length;
  const rings = meridian.map(([s, r]) =>
    Array.from({ length: n }, (_, j) => iso(pointOf(F, s, r, (j / n) * TAU), P)),
  );
  const midC: number[] = [];
  const midS: number[] = [];
  for (let j = 0; j < n; j++) {
    const t = ((j + 0.5) / n) * TAU;
    midC.push(Math.cos(t));
    midS.push(Math.sin(t));
  }
  const seen: boolean[][] = [];
  const tones: number[][] = [];
  for (let i = 0; i < m - 1; i++) {
    const ds = at(meridian, i + 1)[0] - at(meridian, i)[0];
    const dr = at(meridian, i + 1)[1] - at(meridian, i)[1];
    const length = Math.hypot(ds, dr);
    const row: boolean[] = [];
    const toneRow: number[] = [];
    for (let j = 0; j < n; j++) {
      if (length < 1e-9) {
        row.push(false);
        toneRow.push(0);
        continue;
      }
      const c = at(midC, j);
      const s = at(midS, j);
      row.push(ds * (c * uV + s * vV) - dr * aV > 1e-6 * length);
      toneRow.push(bandOf((ds * (c * uL + s * vL) - dr * aL) / length));
    }
    seen.push(row);
    tones.push(toneRow);
  }
  const buckets: string[][] = [[], [], [], [], []];
  const smoothed = smooth ? smoothRows(meridian, F, P, steps) : null;
  for (const [tone, list] of (smoothed ?? []).entries()) at(buckets, tone).push(...list);
  for (let i = 0; i < m - 1; i++) {
    if (smoothed && Math.abs(at(meridian, i + 1)[0] - at(meridian, i)[0]) > 1e-9) continue;
    const keys = at(seen, i).map((visible, j) => (visible ? at(at(tones, i), j) : null));
    for (const { key, run } of groupsOf(keys)) {
      const a = run.map((j) => at(at(rings, i), j));
      const b = run.map((j) => at(at(rings, i + 1), j)).reverse();
      at(buckets, key).push(pathOf(oriented([...a, ...b]), true));
    }
  }
  const phi = Math.atan2(vV, uV);
  const flatV = Math.hypot(uV, vV);
  const rangeOf = (i: number): [number, number] | null => {
    const ds = at(meridian, i + 1)[0] - at(meridian, i)[0];
    const dr = at(meridian, i + 1)[1] - at(meridian, i)[1];
    if (Math.hypot(ds, dr) < 1e-9) return null;
    if (Math.abs(ds) < 1e-9 || flatV < 1e-9) return -dr * aV > 1e-9 ? [-1, 1] : null;
    const c = (dr * aV) / (ds * flatV);
    return ds > 0 ? [Math.max(-1, c), 1] : [-1, Math.min(1, c)];
  };
  const arcsOf = (ranges: readonly ([number, number] | null)[]): [number, number][] => {
    const found = ranges.filter((range): range is [number, number] => range !== null);
    if (found.length < ranges.length) return [];
    const lo = Math.max(...found.map(([x]) => x));
    const hi = Math.min(...found.map(([, x]) => x));
    if (lo >= hi - 1e-9) return [];
    const near = Math.acos(Math.min(1, hi));
    const far = Math.acos(Math.max(-1, lo));
    if (hi >= 1 && lo <= -1) return [[phi, phi + TAU]];
    if (hi >= 1) return [[phi - far, phi + far]];
    if (lo <= -1) return [[phi + near, phi + TAU - near]];
    return [
      [phi + near, phi + far],
      [phi - far, phi - near],
    ];
  };
  const creases: string[] = [];
  for (let i = 1; i < m - 1; i++) {
    const [s, r, soft] = at(meridian, i);
    if (soft || r <= 1e-9) continue;
    for (const [from, to] of arcsOf([rangeOf(i - 1), rangeOf(i)])) {
      const count = Math.max(2, Math.ceil(((to - from) * Math.max(r, 1e-6) * scaleOf(P)) / 1.5));
      creases.push(
        pathOf(
          Array.from({ length: count + 1 }, (_, j) =>
            iso(pointOf(F, s, r, from + ((to - from) * j) / count), P),
          ),
        ),
      );
    }
  }
  const { fill, outline } = outlineOf(meridian, F, P, n, smooth);
  return {
    fill,
    outline,
    crease: creases.join(""),
    top: at(buckets, 4).join(""),
    shades: buckets.slice(0, 4).map((list) => list.join("")),
    seamless: Boolean(smoothed),
  };
}

export const disc = (s0: number, s1: number, r: number, F: Frame, P: Projection): SolidPaths =>
  lathe(
    [
      [s0, 0],
      [s0, r],
      [s1, r],
      [s1, 0],
    ],
    F,
    P,
    stepsFor(r, 32, 160, scaleOf(P)),
  );

export function solidOf(profile: Meridian, F: Frame, P: Projection): SolidPaths {
  const first = at(profile, 0);
  const last = at(profile, profile.length - 1);
  const meridian: MeridianPoint[] = [[first[0], 0], ...profile, [last[0], 0]];
  return lathe(meridian, F, P, stepsFor(widest(profile), 32, 160, scaleOf(P)));
}
