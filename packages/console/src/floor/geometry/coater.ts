/**
 * Slot-die coater, drawn around its floor centre with the web running west to east (+x): the
 * backing film unwinds, passes the backing roll under the slot die, the release liner is laminated
 * on at the nip, and the coated web winds onto the rewind. Hooks: `data-roll` (unwind and rewind,
 * sized by the runtime), `data-web` (the web's thread nodes, see `runtime/drivers/thread`, the die at `data-die`),
 * `data-agit` (the gel pump coupling), `data-streak` anchor and `data-break` (a web break's loose end).
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { consoleSvg, couplingHook, hcyl, rollHook } from "./patch-parts";

const HALF = 15;
const UNWIND: Vec3 = [-58, -HALF, 22];
const REWIND: Vec3 = [58, -HALF, 22];
const BACKING: Vec3 = [-18, -HALF, 30];
const NIP: Vec3 = [16, -HALF, 30];
const BACKING_R = 5;
const NIP_R = 4;
/** The web's nodes (`x, z, radius, live`): off the unwind, over the backing roll and nip, onto the rewind. */
const WEB_NODES: readonly (readonly number[])[] = [
  [UNWIND[0], UNWIND[2], 1, 1],
  [BACKING[0], BACKING[2], BACKING_R, 0],
  [NIP[0], NIP[2], NIP_R, 0],
  [REWIND[0], REWIND[2], 1, 1],
];
export const COATER_PLAN: Plan = { x: -72, y: -22, w: 144, d: 50, r: 3 };
/** The air service's inlet on the filter-regulator at the west end, and the gel pump's suction inlet. */
export const COATER_AIR_IN: Vec3 = [-69, 26, 4];
export const COATER_SUCTION_IN: Vec3 = [-28, 16, 4];

function standSvg(K: Kit, x: number, h: number): string {
  const out: string[] = [];
  for (const y of [-HALF - 3, HALF])
    out.push(K.slab({ x: x - 3, y, w: 6, d: 3, r: 0.4 }, 0, h, { tone: "mid" }, 2, 0.3));
  return out.join("");
}

export function coaterSvg(K: Kit, id: string): string {
  const { slab, cyl, L, k, P } = K;
  const out: string[] = [];
  out.push(slab({ x: -70, y: -HALF - 5, w: 140, d: 4, r: 0.6 }, 0, 6, { tone: "mid" }, 2, 0.3));
  out.push(
    standSvg(K, UNWIND[0], 24),
    standSvg(K, BACKING[0], 34),
    standSvg(K, NIP[0], 40),
    standSvg(K, REWIND[0], 24),
  );
  out.push(slab({ x: -30, y: -HALF - 6, w: 26, d: 6, r: 0.6 }, 0, 44, { tone: "mid" }, 2, 0.4));
  out.push(
    rollHook(UNWIND, "y", HALF * 2, 3, 11, {
      of: "roll_fraction",
      full: 1,
      mode: "area",
      invert: true,
    }),
  );
  out.push(hcyl(K, "y", BACKING, BACKING_R, HALF * 2, { tone: "hi" }));
  out.push(hcyl(K, "y", [NIP[0], NIP[1], NIP[2] + 8], 3.6, HALF * 2, { tone: "mid" }));
  out.push(
    hcyl(K, "y", [NIP[0] + 6, NIP[1], NIP[2] + 14], 5, HALF * 2, {
      tone: "hi",
      className: "pf-liner",
    }),
  );
  out.push(
    `<g class="pf-web" data-web="${WEB_NODES.flat().join(",")}" data-half="${HALF}" data-die="${BACKING[0]}"></g>`,
  );
  out.push(
    `<g data-streak="${BACKING[0] + 8},4,36"></g><g data-break="${(BACKING[0] + REWIND[0]) / 2},0,30"></g>`,
  );
  out.push(hcyl(K, "y", NIP, NIP_R, HALF * 2, { tone: "mid" }));
  out.push(rollHook(REWIND, "y", HALF * 2, 3, 11, { of: "roll_fraction", full: 1, mode: "area" }));
  out.push(
    slab(
      { x: BACKING[0] - 5, y: -HALF - 1, w: 10, d: HALF * 2 + 2, r: 1 },
      39,
      7,
      { tone: "mid", className: "pf-die" },
      2,
      0.4,
    ),
  );
  out.push(L(k.segment([BACKING[0], -HALF, 39], [BACKING[0], HALF, 39], P), { tone: "lo" }));
  out.push(cyl(BACKING[0], -HALF - 4, 2, 46, 0.1, { tone: "mid" }, 12));
  out.push(slab({ x: -34, y: 4, w: 12, d: 8, r: 1 }, 0, 8, { tone: "mid" }, 2, 0.3));
  out.push(
    hcyl(K, "y", [COATER_SUCTION_IN[0], 11, COATER_SUCTION_IN[2]], 1.4, 5, { tone: "mid" }),
    hcyl(K, "y", [COATER_SUCTION_IN[0], 15, COATER_SUCTION_IN[2]], 2.4, 1, { tone: "mid" }),
  );
  out.push(cyl(-28, 8, 2, 8, 4, { tone: "mid" }, 12));
  out.push(couplingHook([-28, 8, 8], 2, "z", 4, "gel_pump_speed", 80));
  out.push(cyl(-28, 8, 3.4, 12, 7, { tone: "mid" }, 16));
  out.push(slab({ x: 24, y: -HALF - 6, w: 22, d: 6, r: 0.6 }, 0, 18, { tone: "mid" }, 2, 0.3));
  out.push(K.dial(`${id}:nip`, 35, -HALF - 3, 18, 3));
  out.push(K.andon(id, 60, -HALF - 2, 24));
  out.push(consoleSvg(K, id, HALF + 10, -6, 10, 16, 28));
  const [ax, ay, az] = COATER_AIR_IN;
  out.push(slab({ x: ax - 3, y: 15, w: 6, d: 5, r: 0.5 }, 0, 18, { tone: "mid" }, 2, 0.3));
  out.push(
    cyl(ax, ay - 5, 1.6, 9, 5, { tone: "lo" }, 12),
    cyl(ax, 17.5, 1.4, 18, 2, { tone: "mid" }, 12),
  );
  out.push(
    hcyl(K, "y", [ax, 19, az], 1.6, ay - 19, { tone: "mid" }),
    hcyl(K, "y", [ax, ay - 1, az], 2.6, 1, { tone: "mid" }),
  );
  return out.join("");
}
