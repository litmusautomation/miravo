import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { tube } from "./line-parts";
import { floorFlange, valve, valveStem } from "./util-parts";

export const PUMP_SUCTION_FACE: Vec3 = [140, -130, 22];
export const PUMP_DISCHARGE_TOP: Vec3 = [126, -130, 64];
export const PUMP_RISER_FOOT: Vec3 = [126, -130, 56.8];
export const PUMP_RISER_R = 3.2;
export const PUMP_PLAN: Plan = { x: 46, y: -150, w: 96, d: 40, r: 3 };

export function pumpSvg(K: Kit, id: string, medium = "coolant", piped = false): string {
  const { k, G, P, S, L, D, slab, cyl, hmi, screws, faceRule } = K;
  const out: string[] = [];
  const y = -130;
  const z = 20;
  const vz = z + 29.2;
  const base = { x: 46, y: y - 20, w: 96, d: 40, r: 2 };
  // the discharge rises a little past the valve and turns straight back, away from the camera and
  // its handwheel, toward the header beyond: a run ending at a flange, carried by a stand on the base plate. Drawn
  // first, so the pump hides what passes behind it; the end flange faces away, so it goes under the run.
  const runZ = z + 50;
  const endY = y - 24;
  if (!piped) {
    out.push(
      S(G.disc(-1.6, 0, PUMP_RISER_R + 2, G.frameAlong([126, endY, runZ], [0, 1, 0]), P), {
        tone: "mid",
      }),
      tube(
        K,
        [PUMP_DISCHARGE_TOP, [126, y, runZ], [126, endY, runZ]],
        PUMP_RISER_R,
        "mid",
        6,
        medium,
        [false, false],
      ),
    );
  }
  out.push(slab(base, 0, 5, { tone: "mid" }, 3, 0.5));
  out.push(
    L(k.planOutline(k.insetPlan(base, 2.4), 5, P, 3), { tone: "faint" }),
    screws(k.corners(base, 4), 5),
  );
  if (!piped) {
    const standZ = runZ - PUMP_RISER_R;
    out.push(
      cyl(126, endY + 7, 2.4, 5, 1, { tone: "lo" }, 18),
      cyl(126, endY + 7, 1.2, 6, standZ - 7, { tone: "mid", crease: "none" }, 12),
      cyl(126, endY + 7, 1.8, standZ - 1, 1, { tone: "mid" }, 16),
    );
  }
  const FM = G.frameAlong([52, y, z], [1, 0, 0]);
  out.push(slab({ x: 56, y: y - 10, w: 30, d: 20, r: 1 }, 5, 6, { tone: "lo" }, 2, 0));
  out.push(
    S(
      G.solidOf(
        [
          [0, 10],
          [2, 11],
          [36, 11],
          [38, 10],
        ],
        FM,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(G.ribsOf(FM, 2, 36, 11, 22, P, { fade: [0.1, 0.55], seams: true }), {
          tone: "lo",
        }),
      },
    ),
  );
  out.push(slab({ x: 64, y: y + 8, w: 10, d: 6, r: 1 }, 24, 6, { tone: "mid" }, 2, 0.3));
  out.push(S(G.disc(38, 42, 3, FM, P), { tone: "mid" }));
  out.push(S(G.disc(42, 52, 6.5, FM, P), { tone: "mid", crease: "lo" }));
  out.push(
    `<path class="iso-line" data-tone="lo" data-spin="pump" data-shaft="52,${y},${z}" data-radius="6.5" data-span="94.3,103.7" data-vapour="136,${y},${z + 2}" data-bearing="86,${y},${z + 12}" d=""/>`,
  );
  out.push(slab({ x: 112, y: y - 10, w: 16, d: 20, r: 1 }, 5, 4, { tone: "lo" }, 2, 0));
  const FV = G.frameAlong([116, y - 8, z + 2], [0, 1, 0]);
  out.push(
    S(
      G.solidOf(
        [
          [0, 14],
          [16, 14],
        ],
        FV,
        P,
      ),
      {
        tone: "mid",
        inner: L(G.arcOf(FV, 8, 14, P), { tone: "faint" }),
      },
    ),
  );
  out.push(S(G.disc(-2, 0, 15.4, FV, P), { tone: "mid" }));
  out.push(D(G.dotsOf(FV, 16, 12.2, 10, P, { fade: [0.04, 0.42] }), { size: 0.4 }));
  out.push(cyl(126, y, 5, z + 12, 14, { tone: "mid" }, 24));
  out.push(cyl(126, y, 7.4, z + 26, 2.4, { tone: "mid" }, 28));
  out.push(
    D(G.dotsOf(G.frameAlong([126, y, z + 28.4], [0, 0, 1]), 0, 5.8, 6, P, { all: true }), {
      size: 0.45,
    }),
  );
  const FS = G.frameAlong([132, y - 0, z + 2], [1, 0, 0]);
  out.push(
    S(G.disc(0, 6, 5, FS, P), { tone: "mid" }),
    S(G.disc(6, 8, 7.4, FS, P), { tone: "mid" }),
  );
  out.push(D(G.dotsOf(FS, 8, 5.9, 6, P, { all: true }), { size: 0.4 }));
  out.push(valve(K, 126, y, vz));
  out.push(
    cyl(126, y, 4.6, vz + 6.8, 0.8, { tone: "mid" }, 24),
    tube(K, [PUMP_RISER_FOOT, [126, y, PUMP_DISCHARGE_TOP[2]]], PUMP_RISER_R, "mid", 2, medium, [
      false,
      false,
    ]),
    valveStem(K, 126, y, vz),
  );
  if (!piped) {
    out.push(floorFlange(K, 150, y, 3.4));
    out.push(
      tube(
        K,
        [
          [140, y, z + 2],
          [150, y, z + 2],
          [150, y, 0.8],
        ],
        3.4,
        "mid",
        5,
        medium,
      ),
    );
  }
  out.push(slab({ x: 58, y: y + 22, w: 38, d: 8, r: 1 }, 0, 24, { tone: "mid" }, 2, 0.4));
  out.push(hmi(id, y + 30, 60, 94, 7, 22));
  out.push(faceRule(y + 30, 60, 3, 22, 2.4));
  return out.join("");
}
