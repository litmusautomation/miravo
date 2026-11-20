/**
 * Utility lines in world coords. Pieces are split by depth: behind a machine or plinth (`off`, drawn
 * before it) and in front of it (`on`, after). `flows` describe the straight legs the runtime rides glints along.
 */
import { depthOf } from "../kit/iso";
import type { Kit } from "../kit/kit";
import { tubePieces, tubeSvg } from "../kit/tube";
import type { Vec3 } from "../kit/types";

export interface PipeRoute {
  readonly id: string;
  readonly medium: string;
  readonly r: number;
  readonly pts: readonly Vec3[];
  /** Chevrons point against the drawn direction (a return line). */
  readonly reverse?: boolean;
  /** The route starts out of an open stub a machine draws (a piped pump's riser), so it has no end ring there. */
  readonly fromStub?: boolean;
  /**
   * Ends that discharge open (into water, through a grating, onto a spout) rather than bolting to
   * a nozzle: no mating flange there in a `flanged` layout. [start, end].
   */
  readonly bare?: readonly [boolean, boolean];
  /** Ends closed by a blind flange (a main's dead end) rather than bolting to a nozzle. [start, end]. */
  readonly blind?: readonly [boolean, boolean];
  /**
   * Bend radius at its corners (default 4.5). A turn that nearly doubles back on screen (east then
   * south) needs a wider one, or the tube's inner side pinches to a point.
   */
  readonly bend?: number;
}

function legsThrough(p: Vec3, pts: readonly Vec3[]): Vec3[] {
  const legs: Vec3[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec3;
    const b = pts[i] as Vec3;
    const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...ab);
    if (!len) continue;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len ** 2,
      ),
    );
    if (
      Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1], a[2] + ab[2] * t - p[2]) < 0.05
    )
      legs.push([ab[0] / len, ab[1] / len, ab[2] / len]);
  }
  return legs;
}

/**
 * How a route's end meets the others: `free` (bolts to a machine or stands open), `on` (the line
 * carries straight on as another route) or a `tee`, a branch onto another route's run of radius `run`.
 */
type Meet = { readonly kind: "free" | "on" } | { readonly kind: "tee"; readonly run: number };

/**
 * A stanchion position, the radius of the pipe it carries, the height of that pipe's axis if not
 * the layout's `z`, and the floor it stands on (default -14, the hall floor between plinths; 0 on a plinth).
 */
export type PipePost = readonly [x: number, y: number, r: number, z?: number, base?: number];

export interface PipeLayout {
  readonly routes: readonly PipeRoute[];
  readonly posts: readonly PipePost[];
  /** Pipe height above the floor along the straight legs. */
  readonly z: number;
  /** Flow paths start where y exceeds this (the far side of the gap). Only with a bench-y `PipeDepth`. */
  readonly flowFromY?: number;
  /**
   * Flow paths also ride raised legs behind this y (a plant on a back plinth, piped above its floor).
   * Only with a bench-y `PipeDepth`.
   */
  readonly flowAloftBeforeY?: number;
  /** Every free end bolts to its nozzle with a mating flange (unless the route marks it `bare`). */
  readonly flanged?: boolean;
}

/**
 * How pieces of a route are layered, and which of its points a flow glint rides. A number is the
 * y of a bench edge: pieces before it are behind (`off`), the rest in front (`on`), and glints ride
 * the straight leg across the gap. A plant with no single bench gives its own `layer` test (which
 * draw slot, 0 first, a piece, stanchion or chevron at that point belongs to) and `glide` selector.
 * Objects must be stable: they key a memo.
 */
export type PipeDepth =
  | number
  | {
      readonly layer: (at: Vec3) => number;
      /** True for the points of a route's path that glints ride along. */
      readonly glide: (p: Vec3) => boolean;
    };

/** A flow path for glints: the filleted stretch of a route that rides glints. */
export interface Flow {
  readonly id: string;
  readonly medium: string;
  readonly r: number;
  readonly path: readonly Vec3[];
  /** Glints run against the drawn direction (a return line). */
  readonly reverse: boolean;
  /** Which ends of `path` bolt to a flange or nozzle (not carried on by another route). [start, end]. */
  readonly capped: readonly [boolean, boolean];
  /** The draw slot of each piece of the route, in order, keyed by where along it the piece ends. */
  readonly slots: readonly (readonly [to: number, slot: number])[];
  /** A machine's own pipe: its glints live in that machine's `[data-glints="<group>"]`, drawn right after the pipe. */
  readonly group?: string;
}

/** A route's end or bend in drawing coordinates, named `<route>-start|end|bend<n>`. */
export interface PipeJoint {
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

export interface Pipes {
  /** Everything drawn before the first slot: stanchions, chevrons and the pieces behind. */
  readonly off: string;
  /** Pieces of a bench-y split in front of the bench; empty for a layered split. */
  readonly on: string;
  /** Markup per draw slot of a layered split (slot 0 is `off`). */
  readonly layers: readonly string[];
  readonly flows: readonly Flow[];
  /** Every route's ends and bends, deduplicated on screen: what the joints probe zooms into. */
  readonly joints: readonly PipeJoint[];
}

function toward(a: Vec3, b: Vec3): Vec3 {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d) || 1;
  return [d[0] / len, d[1] / len, d[2] / len];
}

function onPolyline(p: Vec3, pts: readonly Vec3[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1] as Vec3;
    const b = pts[i] as Vec3;
    const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const t = len2
      ? Math.max(
          0,
          Math.min(
            1,
            ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / len2,
          ),
        )
      : 0;
    if (Math.hypot(a[0] + ab[0] * t - p[0], a[1] + ab[1] * t - p[1], a[2] + ab[2] * t - p[2]) < 0.1)
      return true;
  }
  return false;
}

function lerp(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Where `f` changes value along the segment `a`-`b`: each change as the fractions [lo, hi] that
 * bracket it (sampled in 16 steps, then bisected), lo still on the old value, hi on the new.
 */
function changesAlong<T>(a: Vec3, b: Vec3, f: (p: Vec3) => T): [number, number][] {
  const out: [number, number][] = [];
  let t0 = 0;
  let v0 = f(a);
  for (let k = 1; k <= 16; k++) {
    const t1 = k / 16;
    const v1 = f(lerp(a, b, t1));
    if (v1 !== v0) {
      let [lo, hi] = [t0, t1];
      for (let n = 0; n < 24; n++) {
        const mid = (lo + hi) / 2;
        if (f(lerp(a, b, mid)) === v0) lo = mid;
        else hi = mid;
      }
      out.push([lo, hi]);
    }
    [t0, v0] = [t1, v1];
  }
  return out;
}

export function pipesSvg(K: Kit, layout: PipeLayout, depth: PipeDepth): Pipes {
  const { G, P, S, cyl } = K;
  const {
    routes,
    posts: stanchions,
    z: Z,
    flowFromY = Number.NEGATIVE_INFINITY,
    flowAloftBeforeY = Number.NEGATIVE_INFINITY,
  } = layout;
  const { slot, glide } =
    typeof depth === "number"
      ? {
          slot: (at: Vec3, piece: boolean) => (piece && at[1] >= depth ? 1 : 0),
          glide: (p: Vec3) =>
            p[1] > flowFromY && p[1] < depth - 2 && (p[2] < 3 || p[1] < flowAloftBeforeY),
        }
      : { slot: (at: Vec3) => depth.layer(at), glide: depth.glide };
  /** The path with a point wherever a leg enters or leaves the ridden stretch, so glints ride the leg from there. */
  const atRideEdges = (path: readonly Vec3[]): Vec3[] =>
    path.flatMap((b, i): Vec3[] => {
      const a = path[i - 1];
      if (!a) return [b];
      const cuts = changesAlong(a, b, glide).map(([lo, hi]) =>
        lerp(a, b, glide(lerp(a, b, lo)) ? lo : hi),
      );
      return [...cuts, b];
    });
  /**
   * Arc lengths along `path` where its draw slot changes. Pieces break there, so a pipe crossing a
   * machine's depth is drawn behind it up to the crossing and in front of it after, never all one side.
   */
  const slotBreaks = (path: readonly Vec3[]): number[] => {
    const out: number[] = [];
    let walked = 0;
    path.forEach((b, i) => {
      const a = path[i - 1];
      if (!a) return;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      for (const [lo, hi] of changesAlong(a, b, (p) => slot(p, true)))
        out.push(walked + len * ((lo + hi) / 2));
      walked += len;
    });
    return out;
  };
  const layers: string[][] = [[]];
  const put = (n: number, svg: string, first = false): void => {
    while (layers.length <= n) layers.push([]);
    if (first) layers[n]?.unshift(svg);
    else layers[n]?.push(svg);
  };
  for (const [x, y, r, pz = Z, base = -14] of stanchions)
    put(
      slot([x, y, Math.max(base, 0)], false),
      cyl(x, y, 2.6, base, 1, { tone: "lo" }, 18) +
        cyl(x, y, 0.9, base + 1, pz - r - 2 - base, { tone: "mid", crease: "none" }, 12) +
        cyl(x, y, 1.8, pz - r - 1, 1, { tone: "mid" }, 16),
    );
  const flows: Flow[] = [];
  const meet = (route: PipeRoute, end: 0 | 1): Meet => {
    const n = route.pts.length;
    const tip = route.pts[end ? n - 1 : 0] as Vec3;
    const d = toward(tip, route.pts[end ? n - 2 : 1] as Vec3);
    let run = 0;
    for (const other of routes) {
      if (other === route) continue;
      for (const leg of legsThrough(tip, other.pts)) {
        if (Math.abs(leg[0] * d[0] + leg[1] * d[1] + leg[2] * d[2]) > 0.99) return { kind: "on" };
        run = Math.max(run, other.r);
      }
    }
    return run ? { kind: "tee", run } : { kind: "free" };
  };
  const allMeets = new Map(routes.map((r) => [r, [meet(r, 0), meet(r, 1)] as const]));
  const teeTips: Vec3[] = routes.flatMap((r) =>
    ([0, 1] as const).flatMap((e) =>
      allMeets.get(r)?.[e].kind === "tee" ? [r.pts[e ? r.pts.length - 1 : 0] as Vec3] : [],
    ),
  );
  const slotOfPiece = (piece: { readonly mid: Vec3; readonly points: readonly Vec3[] }): number => {
    const tip = teeTips.find((t) => onPolyline(t, piece.points));
    return slot(tip ?? piece.mid, true);
  };
  for (const route of routes) {
    const meets = allMeets.get(route) as readonly [Meet, Meet];
    const caps: [boolean, boolean] = [
      !route.fromStub && meets[0].kind === "free",
      meets[1].kind === "free",
    ];
    const pts = [...route.pts];
    const behind: [boolean, boolean] = [meets[0].kind === "tee", meets[1].kind === "tee"];
    const path = G.fillet(pts, route.bend ?? 4.5, 8, { P, tube: route.r });
    const pieces = tubePieces(path, route.r, P, { maxLength: 24, caps, breaks: slotBreaks(path) });
    const draw = (inner: string): string =>
      `<g class="sf-pipe" data-medium="${route.medium}" data-route="${route.id}">${inner}</g>`;
    if (layout.flanged)
      for (const end of [0, 1] as const) {
        const piece = end ? pieces[pieces.length - 1] : pieces[0];
        if (!piece || !caps[end] || route.bare?.[end] || route.blind?.[end]) continue;
        const tip = path[end ? path.length - 1 : 0] as Vec3;
        const next = path[end ? path.length - 2 : 1] as Vec3;
        const F = G.frameAlong(tip, [next[0] - tip[0], next[1] - tip[1], next[2] - tip[2]]);
        put(slot(piece.mid, true), draw(S(G.disc(0, 1.6, route.r + 2, F, P), { tone: "mid" })));
      }
    pieces.forEach((piece, i) => {
      const ends = ([0, 1] as const).filter((e) => i === (e ? pieces.length - 1 : 0));
      const n = slotOfPiece(piece);
      put(
        n,
        `${draw(tubeSvg(piece, { tone: "mid" }))}<g data-fl="${route.id}" data-fs="${n}"></g>`,
        ends.some((e) => behind[e]),
      );
    });
    for (const end of [0, 1] as const) {
      const piece = end ? pieces[pieces.length - 1] : pieces[0];
      if (!piece || !route.blind?.[end]) continue;
      const tip = path[end ? path.length - 1 : 0] as Vec3;
      const next = path[end ? path.length - 2 : 1] as Vec3;
      const F = G.frameAlong(tip, [next[0] - tip[0], next[1] - tip[1], next[2] - tip[2]]);
      put(
        slot(piece.mid, true),
        draw(S(G.disc(-1.2, 1.6, route.r + 2, F, P), { tone: "mid" })),
        depthOf(tip, P) < depthOf(next, P),
      );
    }
    const ridden = atRideEdges(path).filter(glide);
    flows.push({
      id: route.id,
      medium: route.medium,
      r: route.r,
      path: ridden,
      reverse: route.reverse ?? false,
      capped: [caps[0] && ridden[0] === path[0], caps[1] && ridden.at(-1) === path.at(-1)],
      slots: pieces.map((piece) => [piece.to, slotOfPiece(piece)] as const),
    });
  }
  for (const route of routes) {
    let best: { a: Vec3; b: Vec3; len: number } | null = null;
    for (let i = 1; i < route.pts.length; i++) {
      const a = route.pts[i - 1] as Vec3;
      const b = route.pts[i] as Vec3;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (a[2] < 3 && b[2] < 3 && (!best || len > best.len)) best = { a, b, len };
    }
    if (!best) continue;
    let d: Vec3 = [(best.b[0] - best.a[0]) / best.len, (best.b[1] - best.a[1]) / best.len, 0];
    if (route.reverse) d = [-d[0], -d[1], -d[2]];
    const side: Vec3 = [-d[1], d[0], 0];
    for (const f of [0.3, 0.62]) {
      const c: [number, number, number] = [
        best.a[0] + (best.b[0] - best.a[0]) * f,
        best.a[1] + (best.b[1] - best.a[1]) * f,
        best.a[2] + (best.b[2] - best.a[2]) * f,
      ];
      c[2] += route.r * 0.98;
      const pt = (s: number, w: number) =>
        K.k.iso([c[0] + d[0] * s + side[0] * w, c[1] + d[1] * s + side[1] * w, c[2]], P);
      const tri = [pt(1.8, 0), pt(-1.2, route.r * 0.75), pt(-0.4, 0), pt(-1.2, -route.r * 0.75)];
      put(
        slot(c, false),
        `<path class="sf-chevron" d="M${tri.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z"/>`,
      );
    }
  }
  const joints = new Map<string, PipeJoint>();
  for (const route of routes)
    route.pts.forEach((p, i) => {
      const [x, y] = K.k.iso(p, P);
      const kind = i === 0 ? "start" : i === route.pts.length - 1 ? "end" : `bend${i}`;
      const key = `${Math.round(x / 3)},${Math.round(y / 3)}`;
      if (!joints.has(key)) joints.set(key, { name: `${route.id}-${kind}`, x, y });
    });
  const out = layers.map((l) => l.join(""));
  return typeof depth === "number"
    ? { off: out[0] ?? "", on: out[1] ?? "", layers: [], flows, joints: [...joints.values()] }
    : { off: out[0] ?? "", on: "", layers: out, flows, joints: [...joints.values()] };
}
