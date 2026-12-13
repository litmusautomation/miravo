/**
 * Small parts the Kestrel machines share: horizontal rolls and shafts, an operator console with its
 * HMI, a guard window, a gowned operator and the runtime hooks for rolls and sight tubes.
 */
import type { Kit } from "../kit/kit";
import type { Plan, SolidStyle, Vec3 } from "../kit/types";

/** A cylinder lying along x or y, from `at` for `len`. */
export function hcyl(
  K: Kit,
  axis: "x" | "y",
  at: Vec3,
  r: number,
  len: number,
  style: SolidStyle = { tone: "mid" },
): string {
  return K.S(
    K.G.disc(0, len, r, K.G.frameAlong(at, axis === "x" ? [1, 0, 0] : [0, 1, 0]), K.P),
    style,
  );
}

/**
 * A console on a post at the machine's front face (`y`): the HMI faces the camera, its bar bound to
 * the asset. `x0..x1` along the face, panel from `z0` to `z1`.
 */
export function consoleSvg(
  K: Kit,
  id: string,
  y: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
): string {
  const cx = (x0 + x1) / 2;
  return (
    K.slab({ x: cx - 1.4, y: y - 3, w: 2.8, d: 2.8, r: 0.6 }, 0, z0, { tone: "mid" }, 2, 0.2) +
    K.slab(
      { x: x0 - 1, y: y - 1.6, w: x1 - x0 + 2, d: 1.6, r: 0.6 },
      z0 - 1,
      z1 - z0 + 2,
      { tone: "mid" },
      2,
      0.2,
    ) +
    K.hmi(id, y, x0, x1, z0, z1)
  );
}

/** A glazed guard on a box's front face (`y`): dark glass with a frame. */
export function guardSvg(
  K: Kit,
  y: number,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
): string {
  const box = `M${x0} ${-z0}H${x1}V${-z1}H${x0}Z`;
  return `<g transform="${K.front(y)}"><path class="cr-glass" d="${box}"/>${K.L(box, { tone: "lo" })}</g>`;
}

/** Casters and a pallet-like base for a wheeled frame on the floor. */
export function castersSvg(K: Kit, plan: Plan): string {
  const out: string[] = [];
  for (const [x, y] of K.byDepth(K.k.corners(plan, 2)))
    out.push(K.cyl(x, y, 1.3, 0, 2.4, { tone: "lo" }, 10));
  return out.join("");
}

/** A gowned operator standing at `[x, y]`, wrapped in a hook group so the runtime can hide them. */
export function operatorSvg(K: Kit, x: number, y: number, hook: string): string {
  return (
    `<g ${hook}>` +
    K.cyl(x, y, 3, 0, 15, { tone: "hi", className: "pf-gown" }, 16) +
    K.cyl(x, y, 2.1, 15, 2.5, { tone: "hi", className: "pf-gown" }, 14) +
    K.cyl(x, y, 1.9, 17.5, 3, { tone: "mid", className: "pf-hood" }, 14) +
    "</g>"
  );
}

/**
 * How a member sizes a roll: `area` reads a 0..1 fill fraction (wound length), `ratio` a diameter
 * against its full diameter. `full` is a parameter name or a number; `invert` unwinds.
 */
interface RollSource {
  readonly of: string;
  readonly full: string | number;
  readonly mode: "area" | "ratio";
  readonly invert?: boolean;
}

/**
 * A roll whose diameter the runtime sets: `data-roll` carries the axis point, its length, and the
 * empty (core) and full radius; the source says which member sizes it.
 */
export function rollHook(
  at: Vec3,
  axis: "x" | "y",
  len: number,
  core: number,
  full: number,
  src: RollSource,
): string {
  return `<g class="pf-roll" data-roll="${at.join(",")},${len},${core},${full}" data-axis="${axis}" data-of="${src.of}" data-full="${src.full}" data-mode="${src.mode}"${src.invert ? ' data-invert=""' : ""}></g>`;
}

/** A coupling the runtime turns at `member / full` (`full` a parameter name or a number). */
export function couplingHook(
  at: Vec3,
  r: number,
  axis: "x" | "y" | "z",
  len: number,
  member: string,
  full: string | number,
): string {
  return `<path class="iso-line" data-tone="lo" data-agit="${at.join(",")},${len},${r}" data-axis="${axis}" data-drive="${member}" data-full="${full}" d=""/>`;
}

/**
 * A sight tube from `z0` to `z1`: the runtime fills it to `of / full` of the asset it belongs to,
 * or, without `of`, to whatever level its layout sets.
 */
export function sightTubeSvg(
  K: Kit,
  x: number,
  y: number,
  z0: number,
  z1: number,
  medium: string,
  of = "",
  full = 100,
): string {
  const src = of ? ` data-of="${of}" data-full="${full}"` : "";
  return (
    K.cyl(x, y, 1.3, z0 - 1.5, 1.5, { tone: "mid" }, 10) +
    K.cyl(x, y, 1, z0, z1 - z0, { tone: "lo", className: "pf-glass" }, 10) +
    `<path class="pf-sight" data-medium="${medium}" data-sight="${x},${y},${z0},${z1}"${src} d=""/>` +
    K.cyl(x, y, 1.3, z1, 1.5, { tone: "mid" }, 10)
  );
}

/** A product-family stripe on a unit's top: hidden until the runtime sets its `data-fam`. */
export function tagSvg(K: Kit, plan: Plan, z: number): string {
  return `<g class="pf-tag" data-tag="">${K.slab(plan, z, 0.8, { tone: "hi", crease: "none" }, 2, 0)}</g>`;
}
