import { iso, pathOf } from "./iso";
import * as G from "./lathe";
import type { Projection, Tone, Vec2, Vec3 } from "./types";

const LIGHT: Vec2 = (() => {
  const length = Math.hypot(-0.55, -0.835);
  return [-0.55 / length, -0.835 / length];
})();

const poly = (points: readonly Vec2[], closed = true): string => pathOf(points, closed);
const at = <T>(list: readonly T[], index: number): T => list[index] as T;

const area = (points: readonly Vec2[]): number =>
  points.reduce((sum, [x, y], index) => {
    const [nx, ny] = at(points, (index + 1) % points.length);
    return sum + x * ny - nx * y;
  }, 0);

interface Frame2 {
  readonly p: Vec2;
  readonly nx: number;
  readonly ny: number;
  readonly half: number;
}

interface Sides {
  readonly left: Vec2[];
  readonly right: Vec2[];
  readonly shineA: Vec2[];
  readonly shineB: Vec2[];
  readonly shadeA: Vec2[];
  readonly shadeB: Vec2[];
}

function sideOf(frames: readonly Frame2[]): Sides {
  const out: Sides = { left: [], right: [], shineA: [], shineB: [], shadeA: [], shadeB: [] };
  for (const { p, nx, ny, half } of frames) {
    out.left.push([p[0] + nx * half, p[1] + ny * half]);
    out.right.push([p[0] - nx * half, p[1] - ny * half]);
    const toward = nx * LIGHT[0] + ny * LIGHT[1];
    const shineAt = half * 0.44 * toward;
    const shineHalf = half * 0.24;
    out.shineA.push([p[0] + nx * (shineAt + shineHalf), p[1] + ny * (shineAt + shineHalf)]);
    out.shineB.push([p[0] + nx * (shineAt - shineHalf), p[1] + ny * (shineAt - shineHalf)]);
    const shadeAt = -half * 0.62 * toward;
    const shadeHalf = half * 0.2;
    out.shadeA.push([p[0] + nx * (shadeAt + shadeHalf), p[1] + ny * (shadeAt + shadeHalf)]);
    out.shadeB.push([p[0] + nx * (shadeAt - shadeHalf), p[1] + ny * (shadeAt - shadeHalf)]);
  }
  return out;
}

interface Spine {
  readonly flat: readonly Vec2[];
  readonly half: readonly number[];
  readonly along: readonly number[];
}

function edgeRuns(
  side: readonly Vec2[],
  along: readonly number[],
  spine: Spine,
  reach: number,
): string {
  const folded = (p: Vec2, s: number): boolean => {
    for (let j = 0; j < spine.flat.length; j++) {
      if (Math.abs(at(spine.along, j) - s) <= reach) continue;
      const q = at(spine.flat, j);
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) < at(spine.half, j) * 0.9) return true;
    }
    return false;
  };
  let out = "";
  let run: Vec2[] = [];
  side.forEach((p, i) => {
    if (folded(p, at(along, i))) {
      if (run.length > 1) out += pathOf(run);
      run = [];
    } else run.push(p);
  });
  if (run.length > 1) out += pathOf(run);
  return out;
}

function capOf(centre: Vec3, tangent: Vec3, radius: number, inward: Vec2, P: Projection) {
  const V = G.viewOf(P);
  let n1 = G.cross3(tangent, V);
  if (G.len3(n1) < 1e-6) n1 = G.frameAlong([0, 0, 0], tangent).u;
  n1 = G.unit3(n1);
  const n2 = G.unit3(G.cross3(tangent, n1));
  const steps = 28;
  const ring = Array.from({ length: steps }, (_, index) => {
    const angle = (index / steps) * Math.PI * 2;
    return iso(
      G.add3(
        centre,
        G.add3(G.mul3(n1, radius * Math.cos(angle)), G.mul3(n2, radius * Math.sin(angle))),
      ),
      P,
    );
  });
  const c = iso(centre, P);
  const probe = iso(G.add3(centre, n2), P);
  const along = (probe[0] - c[0]) * inward[0] + (probe[1] - c[1]) * inward[1];
  const from = along > 0 ? steps / 2 : 0;
  const half = (start: number): Vec2[] =>
    Array.from({ length: steps / 2 + 1 }, (_, index) => at(ring, (start + index) % steps));
  return { ring, arc: half(from), inner: half((from + steps / 2) % steps) };
}

function stripeEnd(
  half: readonly Vec2[],
  centre: Vec2,
  nx: number,
  ny: number,
  from: number,
  to: number,
): Vec2[] {
  const offset = (p: Vec2): number => (p[0] - centre[0]) * nx + (p[1] - centre[1]) * ny;
  const values = half.map(offset);
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  const points: Vec2[] = [];
  const cross = (k: number, level: number): Vec2 => {
    const t = (level - at(values, k)) / (at(values, k + 1) - at(values, k) || 1e-9);
    const a = at(half, k);
    const b = at(half, k + 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  for (let k = 0; k < half.length; k++) {
    const v = at(values, k);
    if (v >= lo && v <= hi) points.push(at(half, k));
    if (k < half.length - 1)
      for (const level of [lo, hi])
        if ((v - level) * (at(values, k + 1) - level) < 0) points.push(cross(k, level));
  }
  const sorted = points
    .map((p): [Vec2, number] => [p, offset(p)])
    .sort((x, y) => (from > to ? y[1] - x[1] : x[1] - y[1]));
  return sorted.map(([p]) => p);
}

interface Span {
  readonly from: number;
  readonly to: number;
  open0: boolean;
  open1: boolean;
  readonly gap0: boolean;
  readonly gap1: boolean;
}

function spansOf(
  total: number,
  gaps: readonly (readonly [number, number])[],
  breaks: readonly number[],
  maxLength: number,
  closed: boolean,
): Span[] {
  const cuts = gaps
    .map(([a, b]): [number, number] => [
      Math.max(0, Math.min(a, b)),
      Math.min(total, Math.max(a, b)),
    ])
    .filter(([a, b]) => b - a > 1e-6)
    .sort((x, y) => x[0] - y[0]);
  const runs: [number, number, boolean, boolean][] = [];
  let pos = 0;
  for (const [a, b] of cuts) {
    if (a > pos + 1e-6) runs.push([pos, a, pos > 0, true]);
    pos = Math.max(pos, b);
  }
  const lastCut = cuts[cuts.length - 1];
  if (total > pos + 1e-6)
    runs.push([
      pos,
      total,
      pos > 0,
      cuts.length > 0 && (lastCut as [number, number])[1] >= total - 1e-6,
    ]);
  const pieces: Span[] = [];
  for (const [from, to, gapStart, gapEnd] of runs) {
    const stops = [
      from,
      ...breaks.filter((b) => b > from + 1e-6 && b < to - 1e-6).sort((x, y) => x - y),
      to,
    ];
    for (let index = 0; index < stops.length - 1; index++) {
      const a = at(stops, index);
      const b = at(stops, index + 1);
      const count = Math.max(1, Math.ceil((b - a) / maxLength - 1e-9));
      for (let c = 0; c < count; c++) {
        pieces.push({
          from: a + ((b - a) * c) / count,
          to: a + ((b - a) * (c + 1)) / count,
          open0: !(index === 0 && c === 0),
          open1: !(index === stops.length - 2 && c === count - 1),
          gap0: index === 0 && c === 0 && gapStart,
          gap1: index === stops.length - 2 && c === count - 1 && gapEnd,
        });
      }
    }
  }
  const head = pieces[0];
  const tail = pieces[pieces.length - 1];
  if (closed && !cuts.length && head && tail) {
    head.open0 = true;
    tail.open1 = true;
  }
  return pieces;
}

interface TubeOptions {
  readonly maxLength?: number;
  readonly spacing?: number;
  readonly closed?: boolean;
  readonly breaks?: readonly number[];
  readonly gaps?: readonly (readonly [number, number])[];
  readonly caps?: boolean | readonly [boolean, boolean];
  readonly stripes?: "auto" | boolean;
}

interface TubePiece {
  readonly mid: Vec3;
  readonly body: string;
  readonly shine: string;
  readonly shade: string;
  readonly edges: string;
  readonly wide: boolean;
  readonly points: readonly Vec3[];
  readonly radii: readonly number[];
  readonly ends: readonly boolean[];
  readonly from: number;
  readonly to: number;
}

export function tubePieces(
  points3: readonly Vec3[],
  radius: number | ((t: number) => number),
  P: Projection,
  {
    maxLength = 30,
    spacing = 2.2,
    closed = false,
    breaks = [],
    gaps = [],
    caps = true,
    stripes = "auto",
  }: TubeOptions = {},
): TubePiece[] {
  const dense = G.resample(points3, spacing);
  const total = G.pathLength(dense);
  const radiusAt = typeof radius === "function" ? radius : () => radius;
  const k = G.scaleOf(P);
  const wide =
    stripes === "auto"
      ? Math.max(...Array.from({ length: 33 }, (_, index) => radiusAt(index / 32))) * k > 1.3
      : Boolean(stripes);
  const lead = 0.5;
  const out: TubePiece[] = [];
  const looped = closed && !gaps.length;
  const wrap = (pos: number): number =>
    looped ? ((pos % total) + total) % total : Math.max(0, Math.min(total, pos));
  const step = Math.max(0.05, Math.min(spacing, total / 4) * 0.5);
  const frameAt = (pos: number, p: Vec2, width: number): Frame2 => {
    const a = iso(G.pointAlong(dense, wrap(pos - step)), P);
    const b = iso(G.pointAlong(dense, wrap(pos + step)), P);
    let tx = b[0] - a[0];
    let ty = b[1] - a[1];
    const length = Math.hypot(tx, ty) || 1;
    tx /= length;
    ty /= length;
    return { p, nx: -ty, ny: tx, half: width };
  };
  const partOf = (start: number, end: number) => {
    let points = G.cut(dense, Math.max(0, start), Math.min(total, end));
    if (looped && start < 0) points = [...G.cut(dense, total + start, total), ...points.slice(1)];
    if (looped && end > total) points = [...points, ...G.cut(dense, 0, end - total).slice(1)];
    let walked = looped ? start : Math.max(0, start);
    const along = points.map((point, index) => {
      if (index > 0) walked += G.len3(G.sub3(point, at(points, index - 1)));
      return walked;
    });
    const flat = points.map((point) => iso(point, P));
    const widths = along.map(
      (pos) => radiusAt(looped ? wrap(pos) / total : Math.min(1, Math.max(0, pos / total))) * k,
    );
    const frames = flat.map((p, index) => frameAt(at(along, index), p, at(widths, index)));
    return { points, flat, widths, frames, along };
  };
  const whole = partOf(0, total);
  const spine: Spine = { flat: whole.flat, half: whole.widths, along: whole.along };
  const reach = (Math.max(...whole.widths) / k) * 1.5;
  const capFlags: readonly [boolean, boolean] = Array.isArray(caps)
    ? (caps as readonly [boolean, boolean])
    : [Boolean(caps), Boolean(caps)];
  for (const piece of spansOf(total, gaps, breaks, maxLength, closed)) {
    const openStart = piece.open0 && (piece.from > 0 || looped);
    const openEnd = piece.open1 && (piece.to < total || looped);
    const body = partOf(
      openStart ? piece.from - lead : piece.from,
      openEnd ? piece.to + lead : piece.to,
    );
    if (body.points.length < 2) continue;
    const stripe =
      openStart || openEnd
        ? partOf(
            openStart ? piece.from - 2 * lead : piece.from,
            openEnd ? piece.to + 2 * lead : piece.to,
          )
        : body;
    const { points: part, flat, widths, frames, along } = body;
    const sides = sideOf(frames);
    const bands = stripe === body ? sides : sideOf(stripe.frames);
    let bodyPath = poly([...sides.left, ...sides.right.slice().reverse()]);
    let edges = !looped
      ? edgeRuns(sides.left, along, spine, reach) + edgeRuns(sides.right, along, spine, reach)
      : pathOf(sides.left) + pathOf(sides.right);
    const ends = [
      !piece.open0 && !looped && (piece.from <= 1e-6 || piece.gap0),
      !piece.open1 && !looped && (piece.to >= total - 1e-6 || piece.gap1),
    ];
    const capped = [ends[0] && (piece.gap0 || capFlags[0]), ends[1] && (piece.gap1 || capFlags[1])];
    const sign = Math.sign(area([...sides.left, ...sides.right.slice().reverse()]));
    const tips: ({ half: Vec2[]; frame: Frame2 } | null)[] = [null, null];
    [0, 1].forEach((side) => {
      if (!capped[side]) return;
      const here = side ? part.length - 1 : 0;
      const other = side ? part.length - 2 : 1;
      const tangent = G.unit3(G.sub3(at(part, side ? here : other), at(part, side ? other : here)));
      const outward = side ? tangent : G.mul3(tangent, -1);
      const inward: Vec2 = [
        at(flat, other)[0] - at(flat, here)[0],
        at(flat, other)[1] - at(flat, here)[1],
      ];
      const { ring, arc, inner } = capOf(at(part, here), tangent, at(widths, here) / k, inward, P);
      const ordered = Math.sign(area(ring)) === sign ? ring : ring.slice().reverse();
      bodyPath += poly(ordered);
      edges += pathOf(arc);
      const open = G.dot3(outward, G.viewOf(P)) > 0;
      if (open) edges += pathOf(inner);
      tips[side] = { half: open ? inner : arc, frame: at(frames, here) };
    });
    const band = (
      a: readonly Vec2[],
      b: readonly Vec2[],
      offsets: (f: Frame2) => [number, number],
    ) => {
      const [tailTip, headTip] = tips;
      const head = headTip ? stripeEnd(...endArgs(headTip, offsets, false)) : [];
      const tail = tailTip ? stripeEnd(...endArgs(tailTip, offsets, true)) : [];
      return poly([...a, ...head, ...b.slice().reverse(), ...tail]);
    };
    const toward = ({ nx, ny }: Frame2): number => nx * LIGHT[0] + ny * LIGHT[1];
    const shineOffsets = (frame: Frame2): [number, number] => [
      frame.half * 0.44 * toward(frame) + frame.half * 0.24,
      frame.half * 0.44 * toward(frame) - frame.half * 0.24,
    ];
    const shadeOffsets = (frame: Frame2): [number, number] => [
      -frame.half * 0.62 * toward(frame) + frame.half * 0.2,
      -frame.half * 0.62 * toward(frame) - frame.half * 0.2,
    ];
    out.push({
      mid: G.pointAlong(dense, (piece.from + piece.to) / 2),
      body: bodyPath,
      shine: band(bands.shineA, bands.shineB, shineOffsets),
      shade: band(bands.shadeA, bands.shadeB, shadeOffsets),
      edges,
      wide,
      points: part,
      radii: widths.map((width) => width / k),
      ends,
      from: piece.from,
      to: piece.to,
    });
  }
  return out;
}

function endArgs(
  tip: { half: Vec2[]; frame: Frame2 },
  offsets: (f: Frame2) => [number, number],
  tail: boolean,
): [Vec2[], Vec2, number, number, number, number] {
  const [o0, o1] = offsets(tip.frame);
  return [tip.half, tip.frame.p, tip.frame.nx, tip.frame.ny, tail ? o1 : o0, tail ? o0 : o1];
}

export function tubeSvg(piece: TubePiece, { tone = "hi" }: { readonly tone?: Tone } = {}): string {
  const shine = piece.wide
    ? `<path class="tb-shine" d="${piece.shine}"/><path class="tb-shade" d="${piece.shade}"/>`
    : "";
  return `<g class="tb"><path class="tb-body" d="${piece.body}"/>${shine}<path class="iso-line tb-edge" data-tone="${tone}" d="${piece.edges}"/></g>`;
}
