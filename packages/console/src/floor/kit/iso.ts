import { tenth } from "./iso-svg";
import type {
  Camera,
  FittedProjection,
  Plan,
  Projection,
  SolidPaths,
  Ticks,
  Vec2,
  Vec3,
} from "./types";

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export { dotsSvg, fadedSvg, lineSvg, solidSvg } from "./iso-svg";

const AZIMUTH = 45;
const ELEVATION = 30;
const SHADES = 4;

const RADIANS = Math.PI / 180;
const UNIT = Math.sqrt(1.6);

export function cameraOf({ scale, azimuth = AZIMUTH, elevation = ELEVATION }: Projection): Camera {
  const a = azimuth * RADIANS;
  const e = elevation * RADIANS;
  return {
    sinA: Math.sin(a),
    cosA: Math.cos(a),
    sinE: Math.sin(e),
    cosE: Math.cos(e),
    k: scale * UNIT,
  };
}

export function iso([x, y, z]: Vec3, projection: Projection): Vec2 {
  const { origin } = projection;
  const { sinA, cosA, sinE, cosE, k } = cameraOf(projection);
  return [
    origin[0] + (x * sinA - y * cosA) * k,
    origin[1] + ((x * cosA + y * sinA) * sinE - z * cosE) * k,
  ];
}

function towardViewer(projection: Projection): Vec2 {
  const { sinA, cosA } = cameraOf(projection);
  return [cosA, sinA];
}

export function depthOf([x, y, z]: Vec3, projection: Projection): number {
  const { sinA, cosA, sinE, cosE } = cameraOf(projection);
  return (x * cosA + y * sinA) * cosE + z * sinE;
}

export function pathOf(points: readonly Vec2[], closed = false): string {
  if (!points.length) return "";
  return (
    points.map(([x, y], at) => `${at ? "L" : "M"}${tenth(x)} ${tenth(y)}`).join("") +
    (closed ? "Z" : "")
  );
}

export function roundedPlan({ x, y, w, d, r }: Plan, steps = 8): Vec2[] {
  const radius = Math.max(0, Math.min(r, w / 2, d / 2));
  const corners: Vec3[] = [
    [x + w - radius, y + radius, -90],
    [x + w - radius, y + d - radius, 0],
    [x + radius, y + d - radius, 90],
    [x + radius, y + radius, 180],
  ];
  const out: Vec2[] = [];
  for (const [cx, cy, start] of corners) {
    const count = radius > 0 ? steps : 0;
    for (let step = 0; step <= count; step++) {
      const angle = (start + (count ? (90 * step) / count : 45)) * RADIANS;
      out.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
    }
  }
  return out;
}

function signedArea(points: readonly Vec2[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index++) {
    const [ax, ay] = points[index] as Vec2;
    const [bx, by] = points[(index + 1) % points.length] as Vec2;
    area += ax * by - bx * ay;
  }
  return area / 2;
}

const oriented = (points: readonly Vec2[]): Vec2[] =>
  signedArea(points) < 0 ? [...points].reverse() : [...points];

function convexHull(points: readonly Vec2[]): Vec2[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as Vec2, lower[lower.length - 1] as Vec2, point) <= 0
    )
      lower.pop();
    lower.push(point);
  }
  const upper: Vec2[] = [];
  for (let index = sorted.length - 1; index >= 0; index--) {
    const point = sorted[index] as Vec2;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as Vec2, upper[upper.length - 1] as Vec2, point) <= 0
    )
      upper.pop();
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function runsOf(flags: readonly boolean[], want: boolean): number[][] {
  const count = flags.length;
  const runs: number[][] = [];
  const start = flags.findIndex((flag, index) => flag !== flags[(index + count - 1) % count]);
  if (start < 0)
    return flags[0] === want
      ? [Array.from({ length: count + 1 }, (_, index) => index % count)]
      : [];
  let run: number[] | null = null;
  for (let step = 0; step < count; step++) {
    const index = (start + step) % count;
    if (flags[index] === want) {
      if (!run) run = [index];
      run.push((index + 1) % count);
    } else if (run) {
      runs.push(run);
      run = null;
    }
  }
  if (run) runs.push(run);
  return runs;
}

function extrude(
  ring: readonly Vec2[],
  z: number,
  height: number,
  projection: Projection,
  bevelBy: number,
): SolidPaths {
  const count = ring.length;
  const counter = signedArea(ring) > 0;
  const [vx, vy] = towardViewer(projection);
  const { sinA, cosA } = cameraOf(projection);
  const normals = ring.map(([ax, ay], index): Vec2 => {
    const [bx, by] = ring[(index + 1) % count] as Vec2;
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy) || 1;
    return counter ? [dy / length, -dx / length] : [-dy / length, dx / length];
  });
  const facing = normals.map(([nx, ny]) => nx * vx + ny * vy > 1e-9);
  const top = ring.map(([x, y]) => iso([x, y, z + height], projection));
  const bottom = ring.map(([x, y]) => iso([x, y, z], projection));
  const at = (list: readonly Vec2[], index: number): Vec2 => list[index] as Vec2;
  const outline: string[] = [];
  const crease: string[] = [];
  for (const run of runsOf(facing, false)) outline.push(pathOf(run.map((i) => at(top, i))));
  for (const run of runsOf(facing, true)) {
    crease.push(pathOf(run.map((i) => at(top, i))));
    if (height > 0) outline.push(pathOf(run.map((i) => at(bottom, i))));
  }
  if (height > 0) {
    for (let index = 0; index < count; index++) {
      if (facing[(index + count - 1) % count] !== facing[index])
        outline.push(pathOf([at(top, index), at(bottom, index)]));
    }
  }
  const fill = pathOf(convexHull([...top, ...bottom]), true);
  const buckets: string[][] = Array.from({ length: SHADES }, () => []);
  if (height > 0) {
    const [lx, ly] = [-sinA, cosA];
    for (let index = 0; index < count; index++) {
      if (!facing[index]) continue;
      const [nx, ny] = normals[index] as Vec2;
      const lit = (nx * lx + ny * ly + 1) / 2;
      const shade = Math.min(SHADES - 1, Math.max(0, Math.floor(lit * SHADES)));
      const next = (index + 1) % count;
      (buckets[shade] as string[]).push(
        pathOf(
          oriented([at(top, index), at(top, next), at(bottom, next), at(bottom, index)]),
          true,
        ),
      );
    }
  }
  let bevel: string | undefined;
  if (bevelBy > 0) {
    const inset = ring.map(([x, y], index): Vec2 => {
      const [ax, ay] = normals[(index + count - 1) % count] as Vec2;
      const [bx, by] = normals[index] as Vec2;
      const mx = ax + bx;
      const my = ay + by;
      const length = Math.hypot(mx, my) || 1;
      return [x - (mx / length) * bevelBy, y - (my / length) * bevelBy];
    });
    const insetTop = inset.map(([x, y]) => iso([x, y, z + height], projection));
    bevel = runsOf(facing, true)
      .map((run) =>
        pathOf([
          at(top, run[0] as number),
          ...run.slice(1, -1).map((i) => at(insetTop, i)),
          at(top, run[run.length - 1] as number),
        ]),
      )
      .join("");
  }
  return {
    fill,
    outline: outline.join(""),
    crease: crease.join(""),
    top: pathOf(oriented(top), true),
    shades: buckets.map((paths) => paths.join("")),
    bevel,
  };
}

export function slabOf(
  plan: Plan,
  z: number,
  height: number,
  projection: Projection,
  steps = 8,
  bevel = 0,
): SolidPaths {
  return extrude(roundedPlan(plan, steps), z, height, projection, bevel);
}

export function circleRing(cx: number, cy: number, radius: number, steps = 40): Vec2[] {
  return Array.from({ length: steps }, (_, step): Vec2 => {
    const angle = (step / steps) * Math.PI * 2;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

export function cylinder(
  cx: number,
  cy: number,
  radius: number,
  z: number,
  height: number,
  projection: Projection,
  steps = 32,
  bevel = 0,
): SolidPaths {
  return extrude(circleRing(cx, cy, radius, steps), z, height, projection, bevel);
}

export const insetPlan = ({ x, y, w, d, r }: Plan, by: number): Plan => ({
  x: x + by,
  y: y + by,
  w: w - by * 2,
  d: d - by * 2,
  r: Math.max(0, r - by),
});

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function onTop(
  points: readonly Vec2[],
  z: number,
  projection: Projection,
  closed = false,
): string {
  return pathOf(
    points.map(([x, y]) => iso([x, y, z], projection)),
    closed,
  );
}

export const planOutline = (plan: Plan, z: number, projection: Projection, steps = 8): string =>
  onTop(roundedPlan(plan, steps), z, projection, true);

export const lineOnTop = (from: Vec2, to: Vec2, z: number, projection: Projection): string =>
  onTop([from, to], z, projection);

export const segment = (from: Vec3, to: Vec3, projection: Projection): string =>
  pathOf([iso(from, projection), iso(to, projection)]);

export const ring = (
  cx: number,
  cy: number,
  radius: number,
  z: number,
  projection: Projection,
  steps = 40,
): string => onTop(circleRing(cx, cy, radius, steps), z, projection, true);

export function corners({ x, y, w, d }: Plan | Omit<Plan, "r">, inset = 0): Vec2[] {
  return [
    [x + inset, y + inset],
    [x + w - inset, y + inset],
    [x + inset, y + d - inset],
    [x + w - inset, y + d - inset],
  ];
}

export function boxCorners({ x, y, w, d }: Plan, z0: number, z1: number): Vec3[] {
  const out: Vec3[] = [];
  for (const px of [x, x + w])
    for (const py of [y, y + d]) for (const z of [z0, z1]) out.push([px, py, z]);
  return out;
}

/** @public Reached through the kit namespaces (`K.k` / `K.G`). */
export function sideArc(
  cx: number,
  cy: number,
  radius: number,
  z: number,
  projection: Projection,
  steps = 24,
): string {
  const [vx, vy] = towardViewer(projection);
  const facing = Math.atan2(vy, vx);
  const points: Vec2[] = [];
  for (let step = 0; step <= steps; step++) {
    const angle = facing - Math.PI / 2 + (step / steps) * Math.PI;
    points.push(iso([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), z], projection));
  }
  return pathOf(points);
}

export function sideSeam(plan: Plan, z: number, projection: Projection, steps = 8): string {
  const points = roundedPlan(plan, steps);
  const count = points.length;
  const counter = signedArea(points) > 0;
  const [vx, vy] = towardViewer(projection);
  const facing = points.map(([ax, ay], index) => {
    const [bx, by] = points[(index + 1) % count] as Vec2;
    const dx = bx - ax;
    const dy = by - ay;
    const [nx, ny]: Vec2 = counter ? [dy, -dx] : [-dy, dx];
    return nx * vx + ny * vy > 1e-9;
  });
  return runsOf(facing, true)
    .map((run) =>
      pathOf(
        run.map((index) => {
          const [px, py] = points[index] as Vec2;
          return iso([px, py, z], projection);
        }),
      ),
    )
    .join("");
}

export function sideRing(
  center: Vec3,
  radius: number,
  axis: "x" | "y",
  projection: Projection,
  steps = 20,
): string {
  const [px, py, pz] = center;
  const points: Vec2[] = [];
  for (let step = 0; step < steps; step++) {
    const angle = (step / steps) * Math.PI * 2;
    const u = radius * Math.cos(angle);
    const v = radius * Math.sin(angle);
    points.push(iso(axis === "x" ? [px, py + u, pz + v] : [px + u, py, pz + v], projection));
  }
  return pathOf(points, true);
}

export function radialTicks(
  cx: number,
  cy: number,
  radius: number,
  count: number,
  every: number,
  z: number,
  lengths: readonly [number, number],
  projection: Projection,
  from = 0,
  span = Math.PI * 2,
): Ticks {
  const minor: string[] = [];
  const major: string[] = [];
  const closed = Math.abs(span - Math.PI * 2) < 1e-9;
  const steps = closed ? count : count + 1;
  for (let index = 0; index < steps; index++) {
    const angle = from + (index / count) * span;
    const big = index % every === 0;
    const inner = radius - (big ? lengths[1] : lengths[0]);
    const sx = Math.sin(angle);
    const sy = -Math.cos(angle);
    (big ? major : minor).push(
      lineOnTop(
        [cx + sx * inner, cy + sy * inner],
        [cx + sx * radius, cy + sy * radius],
        z,
        projection,
      ),
    );
  }
  return { minor: minor.join(""), major: major.join("") };
}

export const haloOf = (plan: Plan, z: number, height: number, projection: Projection): string =>
  slabOf(plan, z, height, projection).fill;

function axisVector(projection: Projection, [dx, dy, dz]: Vec3): Vec2 {
  const origin = iso([0, 0, 0], projection);
  const moved = iso([dx, dy, dz], projection);
  return [moved[0] - origin[0], moved[1] - origin[1]];
}

const fine = (value: number): number => Math.round(value * 100) / 100;

export function translateAlong(projection: Projection, by: Vec3): string {
  const [x, y] = axisVector(projection, by);
  return `translate(${fine(x)} ${fine(y)})`;
}

const thousandth = (value: number): number => Math.round(value * 1000) / 1000;

const matrixOf = (u: Vec2, v: Vec2, origin: Vec2): string =>
  `matrix(${thousandth(u[0])} ${thousandth(u[1])} ${thousandth(v[0])} ${thousandth(v[1])} ${thousandth(origin[0])} ${thousandth(origin[1])})`;

export function sideMatrix(
  at: Vec2,
  z: number,
  projection: Projection,
  face: "left" | "right",
): string {
  const origin = iso([at[0], at[1], z], projection);
  const along = (point: Vec3): Vec2 => {
    const [px, py] = iso(point, projection);
    return [px - origin[0], py - origin[1]];
  };
  const x = along([at[0] + 1, at[1], z]);
  const y = along([at[0], at[1] + 1, z]);
  const up = along([at[0], at[1], z + 1]);
  const down: Vec2 = [-up[0], -up[1]];
  return face === "left" ? matrixOf(x, down, origin) : matrixOf([-y[0], -y[1]], down, origin);
}

interface FitOptions {
  readonly pad?: number;
  readonly headroom?: number;
  readonly azimuth?: number;
  readonly elevation?: number;
}

export function fitProjection(
  points: readonly Vec3[],
  width: number,
  height: number,
  { pad = 24, headroom = 0, azimuth = AZIMUTH, elevation = ELEVATION }: FitOptions = {},
): FittedProjection {
  const unit: Projection = { origin: [0, 0], scale: 1, azimuth, elevation };
  const flat = points.map((point) => iso(point, unit));
  const xs = flat.map(([x]) => x);
  const ys = flat.map(([, y]) => y);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const up = Math.min(...ys);
  const down = Math.max(...ys);
  const scale = Math.min(
    (width - pad * 2) / (right - left),
    (height - pad * 2 - headroom) / (down - up),
  );
  return {
    origin: [
      width / 2 - ((left + right) / 2) * scale,
      headroom + (height - headroom) / 2 - ((up + down) / 2) * scale,
    ],
    scale,
    azimuth,
    elevation,
  };
}
