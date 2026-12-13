/**
 * The Kestrel blending vessels, each around its floor centre. The kettle is a jacketed vessel on
 * legs with a top-mounted agitator drive; the vacuum planetary mixer is a bowl under a lid hung from
 * a hydraulic column, its planetary and disperser drives on the head. Hooks: `data-agit` (a drive
 * coupling the runtime turns, `data-drive` names the member), `data-sight` (level
 * tube), `data-jacket` and `data-seal` (fault anchors), the vacuum dial `<id>:vac`.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { consoleSvg, couplingHook, hcyl, sightTubeSvg } from "./patch-parts";

const KR = 17;
const K_Z0 = 16;
const K_Z1 = 46;

export const KETTLE_PLAN: Plan = { x: -KR - 2, y: -KR - 2, w: KR * 2 + 4, d: KR * 2 + 12, r: KR };
export const KETTLE_OUT: Vec3 = [0, 9, 8];
/**
 * The jacket's hot-water inlet and the purified-water charge inlet, both on the east side and far
 * enough apart in y that their risers stand apart in the view.
 */
export const KETTLE_HW_IN: Vec3 = [KR + 5, 4, 24];
export const KETTLE_PW_IN: Vec3 = [KR + 5, -12, 38];

export function kettleSvg(K: Kit, id: string): string {
  const { k, P, L, cyl, slab, screws } = K;
  const out: string[] = [];
  for (const [x, y] of K.byDepth(k.corners({ x: -12, y: -12, w: 24, d: 24, r: 0 })))
    out.push(
      cyl(x, y, 2, 0, K_Z0 + 2, { tone: "mid" }, 12),
      cyl(x, y, 3, 0, 1, { tone: "lo" }, 12),
    );
  out.push(cyl(0, 0, 8, K_Z0 - 6, 6, { tone: "mid" }, 28));
  out.push(
    cyl(0, 0, 2.2, 4, K_Z0 - 10, { tone: "lo" }, 12),
    cyl(0, 0, 3.2, 7, 2, { tone: "mid" }, 14),
    hcyl(K, "y", [0, 2.6, KETTLE_OUT[2]], 1.6, KETTLE_OUT[1] - 2.6, { tone: "mid" }),
  );
  out.push(
    cyl(0, 0, KR, K_Z0, K_Z1 - K_Z0, {
      tone: "hi",
      inner: L(k.sideArc(0, 0, KR, K_Z0 + 6, P, 36) + k.sideArc(0, 0, KR, K_Z1 - 8, P, 36), {
        tone: "faint",
      }),
    }),
  );
  out.push(`<g data-jacket="${KR * 0.6},${KR * 0.6},${K_Z0 + 8}"></g>`);
  for (const [x1, y, z] of [KETTLE_HW_IN, KETTLE_PW_IN]) {
    const x0 = Math.sqrt(KR * KR - y * y) - 1;
    out.push(
      hcyl(K, "x", [x0, y, z], 1.6, x1 - x0, { tone: "mid" }),
      hcyl(K, "x", [x1 - 1, y, z], 2.6, 1, { tone: "mid" }),
    );
  }
  out.push(
    cyl(0, 0, KR + 0.8, K_Z1, 1.6, { tone: "mid" }, 48),
    cyl(0, 0, KR - 3, K_Z1 + 1.6, 2.4, { tone: "hi" }, 40),
  );
  out.push(screws(k.circleRing(0, 0, KR - 0.2, 12), K_Z1 + 1.6));
  out.push(
    cyl(-8, -6, 2.4, K_Z1 + 4, 3, { tone: "mid" }, 12),
    cyl(8, -7, 3.4, K_Z1 + 4, 4, { tone: "mid" }, 14),
  );
  out.push(slab({ x: -5, y: -5, w: 10, d: 10, r: 1 }, K_Z1 + 4, 4, { tone: "mid" }, 2, 0.3));
  out.push(cyl(0, 0, 3, K_Z1 + 8, 5, { tone: "mid" }, 16));
  out.push(couplingHook([0, 0, K_Z1 + 8], 3, "z", 5, "agitator_speed", "agitator_rpm"));
  out.push(
    cyl(0, 0, 4.6, K_Z1 + 13, 9, { tone: "mid" }, 20),
    cyl(0, 0, 3.6, K_Z1 + 22, 2, { tone: "lo" }, 16),
  );
  out.push(`<g data-seal="0,${KR * 0.3},${K_Z1 + 6}"></g>`);
  out.push(sightTubeSvg(K, KR * 0.72, KR * 0.72, K_Z0 + 2, K_Z1 - 3, "pw", "level_percent", 100));
  out.push(K.dial(`${id}:t`, -9, 7, K_Z1 + 3, 3));
  out.push(K.andon(id, 10, -10, K_Z1 + 8));
  out.push(consoleSvg(K, id, KR + 8, -14, 0, 18, 28));
  return out.join("");
}

const BR = 16;
const BOWL_Z0 = 6;
const BOWL_Z1 = 32;
const HEAD_Z = 44;

export const MIXER_PLAN: Plan = { x: -BR - 3, y: -BR - 12, w: BR * 2 + 6, d: BR * 2 + 22, r: 3 };
export const MIXER_OUT: Vec3 = [0, BR + 6, 11];
export const MIXER_IN: Vec3 = [-BR - 6, 0, 22];
/** The bowl jacket's chilled-water inlet on the east side. */
export const MIXER_JACKET_IN: Vec3 = [BR + 6, 4, 14];

export function planetarySvg(K: Kit, id: string): string {
  const { k, P, L, cyl, slab, screws } = K;
  const out: string[] = [];
  out.push(
    slab(
      { x: -BR - 3, y: -BR - 12, w: BR * 2 + 6, d: BR * 2 + 16, r: 2 },
      0,
      3,
      { tone: "mid" },
      2,
      0.3,
    ),
  );
  out.push(
    slab({ x: -5, y: -BR - 10, w: 10, d: 8, r: 1 }, 3, HEAD_Z + 26, { tone: "mid" }, 2, 0.4),
  );
  out.push(slab({ x: -3, y: -BR - 11, w: 6, d: 2, r: 0.4 }, 10, HEAD_Z + 18, { tone: "lo" }, 2, 0));
  out.push(cyl(0, 0, BR - 4, 3, BOWL_Z0 - 3, { tone: "lo" }, 28));
  out.push(
    cyl(0, 0, BR, BOWL_Z0, BOWL_Z1 - BOWL_Z0, {
      tone: "hi",
      inner: L(k.sideArc(0, 0, BR, BOWL_Z0 + 8, P, 36), { tone: "faint" }),
    }),
  );
  out.push(cyl(0, 0, BR + 1, BOWL_Z1, 2, { tone: "mid" }, 48));
  for (const a of [0.8, 2.4]) {
    const x = Math.cos(a) * (BR - 4);
    const y = Math.sin(a) * (BR - 4);
    out.push(
      cyl(x, y, 1.1, BOWL_Z1 + 2, HEAD_Z - BOWL_Z1 - 2, { tone: "mid", crease: "none" }, 10),
    );
  }
  out.push(cyl(0, 0, BR - 1, BOWL_Z1 + 2, 3, { tone: "mid" }, 40));
  out.push(screws(k.circleRing(0, 0, BR + 0.4, 14), BOWL_Z1 + 2));
  const head: Plan = { x: -BR, y: -BR - 6, w: BR * 2, d: BR + 12, r: 3 };
  out.push(slab(head, HEAD_Z, 12, { tone: "mid" }, 3, 0.6));
  out.push(screws(k.corners(head, 2), HEAD_Z + 12));
  out.push(cyl(-6, -4, 3, HEAD_Z + 12, 4, { tone: "mid" }, 14));
  out.push(couplingHook([-6, -4, HEAD_Z + 12], 3, "z", 4, "planetary_speed", "planetary_rpm"));
  out.push(
    cyl(-6, -4, 5.4, HEAD_Z + 16, 11, { tone: "mid" }, 22),
    cyl(-6, -4, 4.2, HEAD_Z + 27, 2, { tone: "lo" }, 18),
  );
  out.push(cyl(8, -1, 2.2, HEAD_Z + 12, 4, { tone: "mid" }, 12));
  out.push(couplingHook([8, -1, HEAD_Z + 12], 2.2, "z", 4, "disperser_speed", "disperser_rpm"));
  out.push(
    cyl(8, -1, 3.8, HEAD_Z + 16, 14, { tone: "mid" }, 18),
    cyl(8, -1, 2.8, HEAD_Z + 30, 2, { tone: "lo" }, 14),
  );
  out.push(`<g data-seal="${BR * 0.7},${BR * 0.5},${BOWL_Z1 + 2}"></g>`);
  out.push(`<g data-jacket="-6,-4,${HEAD_Z + 20}"></g>`);
  out.push(K.dial(`${id}:vac`, 8, -15, HEAD_Z + 12, 3.6));
  out.push(
    hcyl(K, "y", [0, BR - 3, MIXER_OUT[2]], 1.6, 8, { tone: "mid" }),
    hcyl(K, "y", [0, BR + 4.4, MIXER_OUT[2]], 2.6, 1, { tone: "mid" }),
  );
  out.push(
    hcyl(K, "x", [BR - 1, MIXER_JACKET_IN[1], MIXER_JACKET_IN[2]], 1.6, 7, { tone: "mid" }),
    hcyl(K, "x", [BR + 5, MIXER_JACKET_IN[1], MIXER_JACKET_IN[2]], 2.6, 1, { tone: "mid" }),
  );
  out.push(
    hcyl(K, "x", [-BR - 5.4, 0, 22], 1.6, 7, { tone: "mid" }),
    hcyl(K, "x", [-BR - 5.4, 0, 22], 2.6, 1, { tone: "mid" }),
  );
  out.push(
    sightTubeSvg(K, BR * 0.74, BR * 0.68, BOWL_Z0 + 2, BOWL_Z1 - 2, "gel", "batch_fraction", 1),
  );
  out.push(K.andon(id, -12, -18, HEAD_Z + 12));
  out.push(consoleSvg(K, id, BR + 8, 4, 16, 16, 26));
  return out.join("");
}
