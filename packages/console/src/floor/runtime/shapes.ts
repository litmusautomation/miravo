import {
  circleRing,
  depthOf,
  iso,
  lineOnTop,
  pathOf,
  segment,
  slabOf,
  solidSvg,
} from "@/floor/kit/iso";
import type { Plan, Projection, Vec3 } from "@/floor/kit/types";
import { PI2 } from "./math";

export function workpiece(plan: Plan, z: number, h: number, P: Projection): string {
  const cx = plan.x + plan.w / 2;
  const cy = plan.y + plan.d / 2;
  const r = Math.min(plan.w, plan.d) * 0.2;
  const bore = pathOf(
    circleRing(cx, cy, r, 20).map(([a, b]) => iso([a, b, z + h], P)),
    true,
  );
  return `${solidSvg(slabOf(plan, z, h, P, 2, 0.3), { tone: "hi", lit: true })}<path class="sf-bore" d="${bore}"/>`;
}

export function discPath(
  c: readonly [number, number],
  r: number,
  z: number,
  P: Projection,
  n = 28,
): string {
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const [x, y] = iso([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, z], P);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  return `M${pts.join("L")}Z`;
}

export const LANE_PART: Plan = { x: -3.5, y: 10, w: 7, d: 10, r: 1 };

const viewVectors = new WeakMap<Projection, readonly [number, number, number]>();
function viewVector(P: Projection): readonly [number, number, number] {
  let v = viewVectors.get(P);
  if (!v) {
    const o = depthOf([0, 0, 0], P);
    v = [depthOf([1, 0, 0], P) - o, depthOf([0, 1, 0], P) - o, depthOf([0, 0, 1], P) - o];
    viewVectors.set(P, v);
  }
  return v;
}

export function spinPath(
  P: Projection,
  axis: "x" | "z",
  c: Vec3,
  r: number,
  s0: number,
  s1: number,
  angle: number,
  n: number,
): string {
  const V = viewVector(P);
  let d = "";
  for (let i = 0; i < n; i++) {
    const a = angle + (i * PI2) / n;
    const nrm = axis === "z" ? [Math.cos(a), Math.sin(a), 0] : [0, Math.cos(a), Math.sin(a)];
    if ((nrm[0] ?? 0) * V[0] + (nrm[1] ?? 0) * V[1] + (nrm[2] ?? 0) * V[2] < 0.15) continue;
    const p = (s: number): Vec3 =>
      axis === "z"
        ? [c[0] + r * (nrm[0] ?? 0), c[1] + r * (nrm[1] ?? 0), s]
        : [s, c[1] + r * (nrm[1] ?? 0), c[2] + r * (nrm[2] ?? 0)];
    d += segment(p(s0), p(s1), P);
  }
  return d;
}

export function fanPath(
  P: Projection,
  [x = 0, y = 0, z = 0, r = 0]: readonly number[],
  angle: number,
): string {
  let d = "";
  for (let i = 0; i < 5; i++) {
    const a = angle + (i * PI2) / 5;
    d += lineOnTop(
      [x + Math.cos(a) * 2.4, y + Math.sin(a) * 2.4],
      [x + Math.cos(a + 0.35) * r, y + Math.sin(a + 0.35) * r],
      z,
      P,
    );
  }
  return d;
}

export function paddleBlades(
  P: Projection,
  [x = 0, y = 0, z = 0, r = 0]: readonly number[],
  angle: number,
  axis: "x" | "y" | "z",
  count = 6,
): string {
  const at = (radius: number, width: number, a: number): string => {
    const u = Math.cos(a) * radius - Math.sin(a) * width;
    const v = Math.sin(a) * radius + Math.cos(a) * width;
    const at3: Vec3 =
      axis === "x" ? [x, y + u, z + v] : axis === "y" ? [x + u, y, z + v] : [x + u, y + v, z];
    const [sx, sy] = iso(at3, P);
    return `${sx.toFixed(1)} ${sy.toFixed(1)}`;
  };
  let d = "";
  for (let i = 0; i < count; i++) {
    const a = angle + (i * PI2) / count;
    d += `M${at(3.4, 1.8, a)}L${at(r, 3.4, a)}L${at(r, -1.4, a)}L${at(3.4, -1.8, a)}Z`;
  }
  return d;
}
