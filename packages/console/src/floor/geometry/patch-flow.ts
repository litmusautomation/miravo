/**
 * The units that move between Kestrel's machines, drawn once and shown, hidden or carried by the
 * runtime: kit totes, the coater's gel feed pot, the rack cart filling at the rewind, queued racks,
 * the packing line's belts with their product streams, and pooled movers (racks, totes, cartons,
 * cases). Hooks: `data-queue` (`<queue>:<i>`), `data-rackroll`, `data-mover` (`<kind>:<i>`),
 * `data-stream` (a continuous product stream along a belt), `data-tag` (the product-family stripe).
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { RACK_D, RACK_W, ROLL_LEVELS, rollRails } from "./curing";
import { castersSvg, hcyl, sightTubeSvg, tagSvg } from "./patch-parts";

const shift = (K: Kit, p: Vec3, inner: string): string => {
  const [sx, sy] = K.at(p);
  const [ox, oy] = K.at([0, 0, 0]);
  return `<g transform="translate(${(sx - ox).toFixed(2)} ${(sy - oy).toFixed(2)})">${inner}</g>`;
};

const tag = tagSvg;

export function toteSvg(K: Kit): string {
  const base: Plan = { x: -6, y: -7, w: 12, d: 14, r: 1 };
  return (
    castersSvg(K, base) +
    K.slab(base, 2.4, 10, { tone: "hi", className: "pf-tote" }, 2, 0.4) +
    K.slab(K.k.insetPlan(base, 0.4), 12.4, 1, { tone: "mid" }, 2, 0.2) +
    tag(K, { x: -5, y: -1, w: 10, d: 2, r: 0.3 }, 13.4)
  );
}

/** Hidden slots of a queue, one unit each, back to front. */
export function queueSvg(K: Kit, name: string, at: readonly Vec3[], unit: string): string {
  return K.byDepth(at.map((p) => [p[0], p[1]] as const))
    .map((p) => {
      const i = at.findIndex((q) => q[0] === p[0] && q[1] === p[1]);
      return `<g class="sf-part" data-queue="${name}:${i}">${shift(K, [p[0], p[1], 0], unit)}</g>`;
    })
    .join("");
}

/** Movers start hidden at the origin; the runtime translates them along their paths. */
export function moversSvg(kind: string, n: number, unit: string): string {
  return Array.from(
    { length: n },
    (_, i) => `<g class="sf-part" data-mover="${kind}:${i}">${unit}</g>`,
  ).join("");
}

/** Where the gel line meets the feed pot, and where the pump's suction leaves it, from its centre. */
export const FEED_IN: Vec3 = [0, 13, 11];
export const FEED_OUT: Vec3 = [0, -11, 4];

/** The coater's gel feed pot at `[x, y]`: its sight tube shows the gel waiting for the coater. */
export function feedPotSvg(K: Kit, x: number, y: number): string {
  const { cyl, slab } = K;
  return (
    slab({ x: x - 9, y: y - 9, w: 18, d: 18, r: 1 }, 0, 2, { tone: "lo" }, 2, 0.2) +
    hcyl(K, "y", [x, y + FEED_OUT[1], FEED_OUT[2]], 1.4, 6, { tone: "mid" }) +
    hcyl(K, "y", [x, y + FEED_OUT[1], FEED_OUT[2]], 2.4, 1, { tone: "mid" }) +
    cyl(x, y, 7, 2, 4, { tone: "mid" }, 20) +
    cyl(x, y, 8, 6, 22, { tone: "hi" }, 28) +
    cyl(x, y, 8.6, 28, 1.6, { tone: "mid" }, 28) +
    cyl(x, y, 2, 29.6, 3, { tone: "mid" }, 12) +
    hcyl(K, "y", [x, y + 7, FEED_IN[2]], 1.6, FEED_IN[1] - 7, { tone: "mid" }) +
    hcyl(K, "y", [x, y + FEED_IN[1] - 1, FEED_IN[2]], 2.6, 1, { tone: "mid" }) +
    sightTubeSvg(K, x + 6.4, y + 6.4, 8, 26, "gel")
  );
}

/** The rack cart at the rewind: ten roll positions the coater fills. */
export function rackCartSvg(K: Kit, x: number, y: number): string {
  const base: Plan = { x: x - RACK_W / 2, y: y - RACK_D / 2, w: RACK_W, d: RACK_D, r: 0.6 };
  const out = [castersSvg(K, base), K.slab(base, 2.4, 1.6, { tone: "mid" }, 2, 0.2)];
  for (const [cx, cy] of K.byDepth(K.k.corners(base, 0.8)))
    out.push(
      K.slab({ x: cx - 0.7, y: cy - 0.7, w: 1.4, d: 1.4, r: 0.2 }, 4, 26, { tone: "mid" }, 2, 0),
    );
  out.push(rollRails(K, base, "far"));
  const rolls: { i: number; y: number; z: number }[] = [];
  for (const [lv, z] of ROLL_LEVELS.entries())
    for (const [s, dy] of [-RACK_D / 4, RACK_D / 4].entries())
      rolls.push({ i: lv * 2 + s, y: y + dy, z });
  rolls.sort((a, b) => a.y - b.y || a.z - b.z);
  for (const r of rolls)
    out.push(
      `<g class="sf-part" data-rackroll="${r.i}">${hcyl(K, "x", [base.x + 1, r.y, r.z], 2.3, RACK_W - 2, { tone: "hi", className: "pf-film" })}</g>`,
    );
  out.push(rollRails(K, base, "near"));
  out.push(K.slab({ ...base, x: base.x - 0.4, w: base.w + 0.8 }, 30, 1, { tone: "mid" }, 2, 0.2));
  return out.join("");
}

interface BeltSpan {
  readonly name: string;
  readonly x0: number;
  readonly x1: number;
  /** Whether the belt carries a continuous stream (an empty path the runtime animates). */
  readonly stream: boolean;
}

/** The packing line's belts at `y`; a stream belt gets an empty path the runtime animates. */
export function beltsSvg(
  K: Kit,
  y: number,
  d: number,
  z: number,
  spans: readonly BeltSpan[],
): string {
  const out: string[] = [];
  for (const s of spans) {
    const c = K.conveyor(s.x0, s.x1 - s.x0, y - d / 2, d, z);
    out.push(
      c.back,
      c.belt,
      s.stream
        ? `<path class="pf-stream" data-stream="${s.name}" data-run="${s.x0},${s.x1},${y},${c.top}" d=""/>`
        : "",
      c.front,
    );
  }
  return out.join("");
}

export function cartonSvg(K: Kit): string {
  return K.slab(
    { x: -2.6, y: -2, w: 5.2, d: 4, r: 0.3 },
    0,
    3,
    { tone: "hi", className: "pf-carton" },
    2,
    0.1,
  );
}

export function caseSvg(K: Kit): string {
  return (
    K.slab(
      { x: -5, y: -4, w: 10, d: 8, r: 0.4 },
      0,
      6,
      { tone: "hi", className: "pf-case" },
      2,
      0.2,
    ) + tag(K, { x: -5, y: -0.6, w: 10, d: 1.2, r: 0.2 }, 6)
  );
}
