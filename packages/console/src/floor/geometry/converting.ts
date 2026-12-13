/**
 * The packing line's machines, each around its floor centre with product running west to east (+x)
 * at belt height `BELT_Z`: the rotary die cutter (unwind, die and anvil behind a guard, matrix rewind
 * on top), the pouching machine (film roll, sealing jaws behind a guard), the cartoner (blank magazine,
 * glue unit) and the case packer (erector, tape head, label arm). Hooks: `data-roll`, `data-agit`,
 * `data-jaw`, `data-magazine`, `data-chips` (reject bin), `data-printer` and `data-labelarm`.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { consoleSvg, couplingHook, guardSvg, hcyl, rollHook } from "./patch-parts";

export const BELT_Z = 16;
const HALF_D = 13;

function bodySvg(K: Kit, x0: number, x1: number, h: number): string {
  return (
    K.slab(
      { x: x0, y: -HALF_D, w: x1 - x0, d: HALF_D * 2, r: 1.2 },
      0,
      h,
      { tone: "mid" },
      3,
      0.5,
    ) + K.screws(K.k.corners({ x: x0, y: -HALF_D, w: x1 - x0, d: HALF_D * 2, r: 0 }, 1.6), h)
  );
}

/** Material threaded through `x, z, radius, live` nodes across the rolls' width; the runtime draws it. */
const threadSvg = (nodes: readonly number[]): string =>
  `<path class="pf-film-web" data-thread="${-HALF_D + 2},${HALF_D - 2},${nodes.join(",")}" d=""/>`;

/** A plate from the machine top `z0` carrying a roll's axle end at `z` at `y..y+2`. */
function axleBracket(K: Kit, x: number, y: number, z0: number, z: number): string {
  return (
    K.slab({ x: x - 2, y, w: 4, d: 2, r: 0.4 }, z0, z - z0 + 2, { tone: "mid" }, 2, 0.2) +
    hcyl(K, "y", [x, y - 0.4, z], 1.2, 2.8, { tone: "lo" })
  );
}

export const CUTTER_PLAN: Plan = { x: -34, y: -HALF_D - 2, w: 54, d: HALF_D * 2 + 10, r: 2 };
export const POUCH_PLAN: Plan = { x: -16, y: -HALF_D - 2, w: 32, d: HALF_D * 2 + 10, r: 2 };
export const CARTONER_PLAN: Plan = { x: -15, y: -HALF_D - 6, w: 30, d: HALF_D * 2 + 14, r: 2 };
export const CASE_PLAN: Plan = { x: -16, y: -HALF_D - 2, w: 32, d: HALF_D * 2 + 10, r: 2 };
/** The cartoner's compressed-air inlet (glue unit, blank suction), low on its aisle face west of the console. */
export const CARTONER_AIR_IN: Vec3 = [-8, HALF_D + 4, 4];

/** The die's front end seen through the guard; the rest of it runs inside the body. */
const DIE_Y = HALF_D - 6;
/** The matrix guide roller in front of the rewind: the stripped matrix rises from it onto the roll's near side. */
const MATRIX_GUIDE = [10, 38] as const;

export function cutterSvg(K: Kit, id: string): string {
  const { slab } = K;
  const out: string[] = [];
  for (const y of [-HALF_D, HALF_D - 3])
    out.push(slab({ x: -32, y, w: 5, d: 3, r: 0.4 }, 0, 24, { tone: "mid" }, 2, 0.3));
  out.push(
    rollHook([-29.5, -HALF_D + 2, 22], "y", HALF_D * 2 - 4, 3, 10, {
      of: "unwind_diameter_mm",
      full: "full_diameter_mm",
      mode: "ratio",
    }),
  );
  out.push(threadSvg([-29.5, 22, 1, 1, -14, 27, 0, 0]));
  out.push(bodySvg(K, -14, 18, 34));
  out.push(hcyl(K, "y", [0, DIE_Y, 26], 4.2, HALF_D - 0.4 - DIE_Y, { tone: "hi" }));
  out.push(
    couplingHook([0, DIE_Y, 26], 4.2, "y", HALF_D - 0.4 - DIE_Y, "web_speed", "rated_speed_m_min"),
  );
  out.push(guardSvg(K, HALF_D, -11, 15, 12, 30));
  out.push(
    axleBracket(K, -4, -HALF_D, 34, 44),
    axleBracket(K, MATRIX_GUIDE[0], -HALF_D, 34, MATRIX_GUIDE[1]),
    hcyl(K, "y", [MATRIX_GUIDE[0], -HALF_D + 2, MATRIX_GUIDE[1]], 1.5, HALF_D * 2 - 4, {
      tone: "mid",
    }),
    axleBracket(K, MATRIX_GUIDE[0], HALF_D - 2, 34, MATRIX_GUIDE[1]),
    threadSvg([-12, 34, 0, 0, MATRIX_GUIDE[0], MATRIX_GUIDE[1], -1.5, 0, -4, 44, -1, 1]),
  );
  out.push(
    rollHook([-4, -HALF_D + 2, 44], "y", HALF_D * 2 - 4, 2.5, 8, {
      of: "matrix_rewind_diameter_mm",
      full: "matrix_full_diameter_mm",
      mode: "ratio",
    }),
  );
  out.push(axleBracket(K, -4, HALF_D - 2, 34, 44));
  out.push(
    slab(
      { x: 18, y: HALF_D - 2, w: 8, d: 6, r: 0.6 },
      0,
      8,
      { tone: "lo", className: "pf-bin" },
      2,
      0.3,
    ),
  );
  out.push(`<g data-chips="22,${HALF_D + 1},8"></g>`);
  out.push(K.andon(id, 14, -HALF_D + 3, 34));
  out.push(consoleSvg(K, id, HALF_D + 6, -10, 2, 14, 24));
  return out.join("");
}

export function pouchSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const out: string[] = [];
  out.push(bodySvg(K, -14, 14, 32));
  out.push(slab({ x: -12, y: -HALF_D - 2, w: 6, d: 4, r: 0.6 }, 32, 12, { tone: "mid" }, 2, 0.3));
  out.push(threadSvg([-6, 44, 1, 1, 3, 32, 0, 0]));
  out.push(
    rollHook([-6, -HALF_D + 2, 44], "y", HALF_D * 2 - 4, 2.5, 8, {
      of: "film_roll_diameter_mm",
      full: "film_roll_full_mm",
      mode: "ratio",
    }),
  );
  for (const [i, x] of [-3, 3].entries())
    out.push(
      `<g class="pf-jaw" data-jaw="${i ? 1 : -1}">${slab({ x: x - 1.2, y: HALF_D - 5, w: 2.4, d: 3, r: 0.4 }, 15, 8, { tone: "hi" }, 2, 0.2)}</g>`,
    );
  out.push(guardSvg(K, HALF_D, -11, 11, 10, 28));
  out.push(
    `<g data-printer="8,${-HALF_D + 4},36">${cyl(8, -HALF_D + 4, 2.4, 32, 4, { tone: "mid" }, 12)}</g>`,
  );
  out.push(K.andon(id, 10, 4, 32));
  out.push(consoleSvg(K, id, HALF_D + 6, -8, 4, 14, 24));
  return out.join("");
}

export function cartonerSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const out: string[] = [];
  out.push(slab({ x: -12, y: -HALF_D - 6, w: 14, d: 8, r: 0.6 }, 0, 24, { tone: "mid" }, 2, 0.3));
  out.push(`<g class="pf-blanks" data-magazine="-11,${-HALF_D - 5},24,12,6,14"></g>`);
  out.push(bodySvg(K, -13, 13, 30));
  out.push(guardSvg(K, HALF_D, -10, 10, 10, 26));
  out.push(cyl(9, -HALF_D + 4, 3.4, 30, 6, { tone: "mid" }, 16));
  out.push(K.andon(id, -9, 6, 30));
  const [ax, ay, az] = CARTONER_AIR_IN;
  out.push(
    hcyl(K, "y", [ax, HALF_D - 1, az], 1.6, ay - HALF_D + 1, { tone: "mid" }),
    hcyl(K, "y", [ax, ay - 1, az], 2.6, 1, { tone: "mid" }),
  );
  out.push(consoleSvg(K, id, HALF_D + 6, 2, 12, 14, 24));
  return out.join("");
}

export function casePackerSvg(K: Kit, id: string): string {
  const { slab, cyl } = K;
  const out: string[] = [];
  out.push(slab({ x: -15, y: -HALF_D - 2, w: 10, d: 10, r: 0.6 }, 0, 18, { tone: "mid" }, 2, 0.3));
  out.push(bodySvg(K, -14, 14, 36));
  out.push(guardSvg(K, HALF_D, -11, 11, 12, 32));
  out.push(
    rollHook([6, -HALF_D + 2, 40], "y", 5, 1.6, 4.5, {
      of: "tape_remaining_pct",
      full: 100,
      mode: "area",
    }),
  );
  out.push(slab({ x: 13, y: 2, w: 3, d: 6, r: 0.4 }, 18, 10, { tone: "mid" }, 2, 0.2));
  out.push(
    `<g class="pf-labelarm" data-labelarm="">${slab({ x: 15, y: 3, w: 6, d: 4, r: 0.4 }, 22, 3, { tone: "hi" }, 2, 0.2)}</g>`,
  );
  out.push(cyl(-8, -4, 2, 36, 3, { tone: "mid" }, 12));
  out.push(K.dial(`${id}:air`, -8, -4, 39, 2.6));
  out.push(K.andon(id, 10, -8, 36));
  out.push(consoleSvg(K, id, HALF_D + 6, -10, 2, 14, 24));
  return out.join("");
}
