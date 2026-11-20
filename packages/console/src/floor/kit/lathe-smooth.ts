import { iso, pathOf } from "./iso";
import {
  BANDS,
  bandOf,
  dot3,
  lightOf,
  type MeridianPoint,
  oriented,
  pointOf,
  scaleOf,
  TAU,
  viewOf,
} from "./lathe-core";
import type { Frame, Projection, Vec2 } from "./types";

type Meridian = readonly MeridianPoint[];

interface CurveFn {
  radius(s: number): number;
}
interface Curve extends CurveFn {
  slope(s: number): number;
}

interface Arc {
  tone: number;
  from: number;
  to: number;
}

interface View {
  readonly a: number;
  readonly flat: number;
  readonly phi: number;
}

interface Level {
  readonly i: number;
  readonly u: number;
  readonly groups: Map<number, Arc[]>;
}

const at = <T>(list: readonly T[], index: number): T => list[index] as T;
const wrapAngle = (angle: number): number => ((angle % TAU) + TAU) % TAU;

function labelledArcs(nr: number, na: number, view: View, light: View, gr: number, ga: number) {
  const cuts: number[] = [];
  if (Math.abs(gr) > 1e-9) {
    const visibleCut = -(ga * view.a) / (gr * view.flat);
    if (visibleCut > -1 && visibleCut < 1) {
      const d = Math.acos(visibleCut);
      cuts.push(view.phi - d, view.phi + d);
    }
  }
  if (Math.abs(nr) > 1e-9) {
    for (const threshold of BANDS) {
      const c = (threshold - na * light.a) / (nr * light.flat);
      if (c > -1 && c < 1) {
        const d = Math.acos(c);
        cuts.push(light.phi - d, light.phi + d);
      }
    }
  }
  const sorted = [...new Set(cuts.map((angle) => Math.round(wrapAngle(angle) * 1e9) / 1e9))].sort(
    (a, b) => a - b,
  );
  const label = (angle: number): number => {
    const facing = gr * view.flat * Math.cos(angle - view.phi) + ga * view.a;
    if (facing <= 1e-9) return -1;
    return bandOf(nr * light.flat * Math.cos(angle - light.phi) + na * light.a);
  };
  if (!sorted.length) {
    const tone = label(0);
    return tone < 0 ? [] : [{ tone, from: 0, to: TAU }];
  }
  const arcs: Arc[] = sorted.map((from, index) => {
    const to = index + 1 < sorted.length ? at(sorted, index + 1) : at(sorted, 0) + TAU;
    return { tone: label((from + to) / 2), from, to };
  });
  const merged: Arc[] = [];
  for (const arc of arcs) {
    const last = merged[merged.length - 1];
    if (last && last.tone === arc.tone && Math.abs(last.to - arc.from) < 1e-9) last.to = arc.to;
    else merged.push({ ...arc });
  }
  const head = merged[0];
  const tail = merged[merged.length - 1];
  if (
    head &&
    tail &&
    merged.length > 1 &&
    head.tone === tail.tone &&
    Math.abs(tail.to - TAU - head.from) < 1e-9
  ) {
    merged.pop();
    head.from = tail.from - TAU;
  }
  return merged.filter((arc) => arc.tone >= 0);
}

function hermiteSlopes(run: readonly (readonly [number, number])[]): number[] {
  const n = run.length - 1;
  const h = Array.from({ length: n }, (_, j) => at(run, j + 1)[0] - at(run, j)[0]);
  const delta = h.map((value, j) => (at(run, j + 1)[1] - at(run, j)[1]) / value);
  const d: number[] = new Array(n + 1).fill(0);
  const end = (h0: number, h1: number, d0: number, d1: number): number => {
    let value = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (Math.sign(value) !== Math.sign(d0)) value = 0;
    else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(value) > Math.abs(3 * d0)) value = 3 * d0;
    return value;
  };
  if (n === 1) {
    d[0] = at(delta, 0);
    d[1] = at(delta, 0);
  } else {
    d[0] = end(at(h, 0), at(h, 1), at(delta, 0), at(delta, 1));
    d[n] = end(at(h, n - 1), at(h, n - 2), at(delta, n - 1), at(delta, n - 2));
  }
  for (let k = 1; k < n; k++) {
    if (at(delta, k - 1) * at(delta, k) <= 0) continue;
    const w1 = 2 * at(h, k) + at(h, k - 1);
    const w2 = at(h, k) + 2 * at(h, k - 1);
    d[k] = (w1 + w2) / (w1 / at(delta, k - 1) + w2 / at(delta, k));
  }
  return d;
}

export function curveRuns(meridian: Meridian): (Curve | null)[] {
  const m = meridian.length;
  const segments: (Curve | null)[] = new Array(m - 1).fill(null);
  let start = 0;
  while (start < m - 1) {
    let end = start + 1;
    while (
      end < m - 1 &&
      at(meridian, end)[2] &&
      Math.abs(at(meridian, end + 1)[0] - at(meridian, end)[0]) > 1e-9 &&
      Math.abs(at(meridian, end)[0] - at(meridian, end - 1)[0]) > 1e-9
    )
      end++;
    const run = meridian.slice(start, end + 1).map(([s, r]): [number, number] => [s, r]);
    const n = run.length - 1;
    if (n >= 2 && run.every((p, j) => j === 0 || Math.abs(p[0] - at(run, j - 1)[0]) > 1e-9)) {
      const d = hermiteSlopes(run);
      for (let j = 0; j < n; j++) {
        const [s0, r0] = at(run, j);
        const [s1, r1] = at(run, j + 1);
        const hj = s1 - s0;
        const d0 = at(d, j);
        const d1 = at(d, j + 1);
        const radius = (s: number): number => {
          const t = (s - s0) / hj;
          return (
            (2 * t ** 3 - 3 * t ** 2 + 1) * r0 +
            (t ** 3 - 2 * t ** 2 + t) * hj * d0 +
            (-2 * t ** 3 + 3 * t ** 2) * r1 +
            (t ** 3 - t ** 2) * hj * d1
          );
        };
        const slope = (s: number): number => {
          const t = (s - s0) / hj;
          return (
            ((6 * t ** 2 - 6 * t) * r0 + (6 * t - 6 * t ** 2) * r1) / hj +
            (3 * t ** 2 - 4 * t + 1) * d0 +
            (3 * t ** 2 - 2 * t) * d1
          );
        };
        segments[start + j] = { radius, slope };
      }
    }
    start = end;
  }
  return segments;
}

export function curved(
  meridian: Meridian,
  P: Projection,
  segments: readonly (CurveFn | null)[],
): MeridianPoint[] {
  const k = scaleOf(P);
  const out: MeridianPoint[] = [at(meridian, 0)];
  for (let i = 0; i < meridian.length - 1; i++) {
    const curve = segments[i];
    if (curve) {
      const split = (a: number, b: number, level: number): void => {
        const mid = (a + b) / 2;
        const chord = (curve.radius(a) + curve.radius(b)) / 2;
        if (level < 6 && Math.abs(curve.radius(mid) - chord) * k > 0.2) {
          split(a, mid, level + 1);
          out.push([mid, curve.radius(mid), 1]);
          split(mid, b, level + 1);
        }
      };
      split(at(meridian, i)[0], at(meridian, i + 1)[0], 0);
    }
    out.push(at(meridian, i + 1));
  }
  return out;
}

const ROWS = 6;
const ERROR = 0.35;
const DEEPEST = 8;
const FINENESS = 0.1;

export function smoothRows(meridian: Meridian, F: Frame, P: Projection, steps: number): string[][] {
  const V = viewOf(P);
  const L = lightOf(P);
  const view: View = {
    a: dot3(F.a, V),
    flat: Math.hypot(dot3(F.u, V), dot3(F.v, V)),
    phi: Math.atan2(dot3(F.v, V), dot3(F.u, V)),
  };
  const light: View = {
    a: dot3(F.a, L),
    flat: Math.hypot(dot3(F.u, L), dot3(F.v, L)),
    phi: Math.atan2(dot3(F.v, L), dot3(F.u, L)),
  };
  const m = meridian.length;
  const faces: Vec2[] = [];
  for (let i = 0; i < m - 1; i++) {
    const ds = at(meridian, i + 1)[0] - at(meridian, i)[0];
    const dr = at(meridian, i + 1)[1] - at(meridian, i)[1];
    const length = Math.hypot(ds, dr) || 1;
    faces.push([ds / length, -dr / length]);
  }
  const splines = curveRuns(meridian);
  const vertexNormal = (index: number, own: Vec2): Vec2 => {
    if (index <= 0 || index >= m - 1 || !at(meridian, index)[2]) return own;
    const a = at(faces, index - 1);
    const b = at(faces, index);
    const x = a[0] + b[0];
    const y = a[1] + b[1];
    const length = Math.hypot(x, y) || 1;
    return [x / length, y / length];
  };
  const normalAt = (i: number, u: number): Vec2 => {
    const s0 = at(meridian, i)[0];
    const s1 = at(meridian, i + 1)[0];
    const s = s0 + (s1 - s0) * u;
    const sign = Math.sign(s1 - s0) || 1;
    const spline = splines[i];
    if (spline) {
      const length = Math.hypot(1, spline.slope(s));
      return [sign / length, (-sign * spline.slope(s)) / length];
    }
    const a = vertexNormal(i, at(faces, i));
    const b = vertexNormal(i + 1, at(faces, i));
    const x = a[0] + (b[0] - a[0]) * u;
    const y = a[1] + (b[1] - a[1]) * u;
    const length = Math.hypot(x, y) || 1;
    return [x / length, y / length];
  };
  const pointAt = (i: number, u: number, angle: number): Vec2 => {
    const [s0, r0] = at(meridian, i);
    const [s1, r1] = at(meridian, i + 1);
    const s = s0 + (s1 - s0) * u;
    const spline = splines[i];
    return iso(pointOf(F, s, spline ? spline.radius(s) : r0 + (r1 - r0) * u, angle), P);
  };
  const buckets: string[][] = [[], [], [], [], []];
  const fine = TAU / Math.max(24, Math.min(192, steps * 1.5));
  const arcPoints = (i: number, u: number, from: number, to: number): Vec2[] => {
    const count = Math.max(1, Math.ceil((to - from) / fine));
    return Array.from({ length: count + 1 }, (_, index) =>
      pointAt(i, u, from + ((to - from) * index) / count),
    );
  };
  const centreOf = (arc: Arc, reference: number): number =>
    ((((arc.from + arc.to) / 2 - reference) % TAU) + TAU) % TAU;
  const levelOf = (i: number, u: number): Level => {
    const [nr, na] = normalAt(i, u);
    const groups = new Map<number, Arc[]>();
    const own = at(faces, i);
    for (const arc of labelledArcs(nr, na, view, light, own[0], own[1])) {
      const list = groups.get(arc.tone);
      if (list) list.push(arc);
      else groups.set(arc.tone, [arc]);
    }
    for (const list of groups.values())
      list.sort((x, y) => centreOf(x, light.phi) - centreOf(y, light.phi));
    return { i, u, groups };
  };
  const same = (x: Level, y: Level): boolean => {
    if (x.groups.size !== y.groups.size) return false;
    for (const [tone, list] of x.groups)
      if ((y.groups.get(tone) ?? []).length !== list.length) return false;
    return true;
  };
  const align = (reference: Arc, arc: Arc): Arc => {
    const out = { ...arc };
    const centre = (reference.from + reference.to) / 2;
    while ((out.from + out.to) / 2 - centre > Math.PI) {
      out.from -= TAU;
      out.to -= TAU;
    }
    while (centre - (out.from + out.to) / 2 > Math.PI) {
      out.from += TAU;
      out.to += TAU;
    }
    return out;
  };
  const arcAt = (level: Level, tone: number, index: number): Arc =>
    at(level.groups.get(tone) as Arc[], index);
  const strayOf = (i: number, a: Level, mid: Level, b: Level): number => {
    let worst = 0;
    for (const [tone, list] of mid.groups) {
      list.forEach((arc, index) => {
        const lo = align(arc, arcAt(a, tone, index));
        const hi = align(arc, arcAt(b, tone, index));
        for (const key of ["from", "to"] as const) {
          const p = pointAt(i, mid.u, arc[key]);
          const p0 = pointAt(i, a.u, lo[key]);
          const p1 = pointAt(i, b.u, hi[key]);
          worst = Math.max(
            worst,
            Math.hypot(p[0] - (p0[0] + p1[0]) / 2, p[1] - (p0[1] + p1[1]) / 2),
          );
        }
      });
    }
    return worst;
  };
  const sheet = (tone: number, levels: readonly Level[]): void => {
    const first = at(levels, 0);
    const last = levels.length - 1;
    const lastLevel = at(levels, last);
    for (const [index, arc] of (first.groups.get(tone) as Arc[]).entries()) {
      const chain: Arc[] = [arc];
      for (let k = 1; k < levels.length; k++)
        chain.push(align(at(chain, k - 1), arcAt(at(levels, k), tone, index)));
      const lastArc = at(chain, last);
      const points: Vec2[] = [...arcPoints(first.i, first.u, arc.from, arc.to)];
      for (let k = 1; k < last; k++) {
        const level = at(levels, k);
        points.push(pointAt(level.i, level.u, at(chain, k).to));
      }
      points.push(...arcPoints(lastLevel.i, lastLevel.u, lastArc.from, lastArc.to).reverse());
      for (let k = last - 1; k >= 1; k--) {
        const level = at(levels, k);
        points.push(pointAt(level.i, level.u, at(chain, k).from));
      }
      at(buckets, tone).push(pathOf(oriented(points), true));
    }
  };
  const strip = (tone: number, a: Level, b: Level): void => {
    const below = a.groups.get(tone) ?? [];
    const above = (b.groups.get(tone) ?? []).map((arc) => ({ arc, used: false }));
    const quad = (lo: Pick<Arc, "from" | "to">, hi: Pick<Arc, "from" | "to">): void => {
      const points = [
        ...arcPoints(a.i, a.u, lo.from, lo.to),
        ...arcPoints(b.i, b.u, hi.from, hi.to).reverse(),
      ];
      at(buckets, tone).push(pathOf(oriented(points), true));
    };
    for (const arc of below) {
      let best: { arc: Arc; used: boolean } | null = null;
      let score = Number.NEGATIVE_INFINITY;
      for (const entry of above) {
        if (entry.used) continue;
        const aligned = align(arc, entry.arc);
        const value = Math.min(arc.to, aligned.to) - Math.max(arc.from, aligned.from);
        if (value > score) {
          score = value;
          best = entry;
        }
      }
      if (best && score > -0.05) {
        best.used = true;
        quad(arc, align(arc, best.arc));
      } else {
        const centre = (arc.from + arc.to) / 2;
        quad(arc, { from: centre, to: centre });
      }
    }
    for (const entry of above) {
      if (entry.used) continue;
      const centre = (entry.arc.from + entry.arc.to) / 2;
      quad({ from: centre, to: centre }, entry.arc);
    }
  };
  const scale = scaleOf(P);
  let run: Level[] = [];
  const flush = (): void => {
    const tones = [...new Set(run.flatMap((level) => [...level.groups.keys()]))].sort(
      (x, y) => x - y,
    );
    for (const tone of tones) {
      const countOf = (level: Level): number => (level.groups.get(tone) ?? []).length;
      let start = 0;
      for (let index = 1; index <= run.length; index++) {
        if (index < run.length && countOf(at(run, index - 1)) === countOf(at(run, index))) continue;
        if (index - 1 > start && countOf(at(run, start))) sheet(tone, run.slice(start, index));
        if (index < run.length) strip(tone, at(run, index - 1), at(run, index));
        start = index;
      }
    }
    run = [];
  };
  for (let i = 0; i < m - 1; i++) {
    const ds = at(meridian, i + 1)[0] - at(meridian, i)[0];
    if (Math.abs(ds) < 1e-9) {
      flush();
      continue;
    }
    const reach = (Math.hypot(ds, at(meridian, i + 1)[1] - at(meridian, i)[1]) * scale) / ROWS;
    const limit = Math.max(
      1,
      Math.min(DEEPEST, Math.ceil(Math.log2(Math.max(2, reach / FINENESS)))),
    );
    const coarse = Array.from({ length: ROWS + 1 }, (_, index) => levelOf(i, index / ROWS));
    run.push(at(coarse, 0));
    const refine = (a: Level, b: Level, depth: number): void => {
      const mid = levelOf(i, (a.u + b.u) / 2);
      const split =
        depth < limit &&
        (!same(a, b) || !same(a, mid) || (depth < 6 && strayOf(i, a, mid, b) > ERROR));
      if (!split) {
        run.push(b);
        return;
      }
      refine(a, mid, depth + 1);
      refine(mid, b, depth + 1);
    };
    for (let index = 1; index <= ROWS; index++) refine(at(coarse, index - 1), at(coarse, index), 0);
  }
  flush();
  return buckets;
}
