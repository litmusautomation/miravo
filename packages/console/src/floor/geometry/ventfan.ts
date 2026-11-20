import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

export const VENT_PLAN: Plan = { x: -15, y: 0, w: 30, d: 14, r: 1.5 };
const CENTRE_Z = 30;
const STUB_R = 12.5;
const PLATE = 2.2;
const STUB_END = 11;

export function ventFanSvg(K: Kit, _id: string): string {
  const { k, G, P, L, D, S, slab, cyl, screws, faceRule } = K;
  const out: string[] = [];
  const FY = G.frameAlong([0, 0, CENTRE_Z], [0, 1, 0]);
  out.push(slab({ x: -15, y: 0, w: 30, d: 9, r: 1 }, 0, 1.4, { tone: "lo" }, 2, 0.3));
  out.push(screws(k.corners({ x: -15, y: 0, w: 30, d: 9 }, 1.6), 1.4));
  for (const bx of [-11, 8])
    out.push(
      slab(
        { x: bx, y: 0, w: 3, d: 7, r: 0.5 },
        1.4,
        CENTRE_Z - 15 - 1.4 + 0.4,
        { tone: "mid" },
        2,
        0.2,
      ),
    );
  out.push(
    slab({ x: -14.5, y: 0, w: 29, d: PLATE, r: 1 }, CENTRE_Z - 15, 30, { tone: "mid" }, 2, 0.3),
  );
  out.push(
    D(
      [
        [-12.4, 13.2],
        [12.4, 13.2],
        [-12.4, -13.2],
        [12.4, -13.2],
      ].map(([x = 0, z = 0]) => k.iso([x, PLATE + 0.1, CENTRE_Z + z], P)),
      { size: 0.45 },
    ),
  );
  out.push(S(G.disc(PLATE, STUB_END, STUB_R, FY, P), { tone: "mid" }));
  for (const y of [5.4, 8.2])
    out.push(L(k.sideRing([0, y, CENTRE_Z], STUB_R, "y", P, 32), { tone: "faint" }));
  out.push(S(G.disc(STUB_END - 1.8, STUB_END, STUB_R + 1.2, FY, P), { tone: "mid" }));
  out.push(S(G.disc(STUB_END - 0.4, STUB_END, STUB_R - 1.6, FY, P), { tone: "lo" }));
  out.push(
    `<path class="gs-blade" data-vfan="0,${STUB_END + 0.3},${CENTRE_Z},${STUB_R - 2.6}" data-top="0,${STUB_END},${CENTRE_Z + STUB_R + 4}" data-bearing="0,${STUB_END - 3},${CENTRE_Z + STUB_R}" d=""/>`,
  );
  out.push(
    S(G.disc(STUB_END, STUB_END + 2.4, 3, FY, P), { tone: "mid" }),
    S(G.disc(STUB_END + 2.2, STUB_END + 3, 1.6, FY, P), { tone: "lo" }),
  );
  const guard: string[] = [];
  const gy = STUB_END + 1.6;
  for (const r of [5.5, STUB_R - 2]) guard.push(k.sideRing([0, gy, CENTRE_Z], r, "y", P, 28));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    guard.push(
      k.segment(
        [Math.cos(a) * 3, gy, CENTRE_Z + Math.sin(a) * 3],
        [Math.cos(a) * (STUB_R - 2), gy, CENTRE_Z + Math.sin(a) * (STUB_R - 2)],
        P,
      ),
    );
  }
  out.push(L(guard.join(""), { tone: "mid" }));
  out.push(
    slab(
      { x: -4.5, y: 3, w: 9, d: 6, r: 0.8 },
      CENTRE_Z + STUB_R - 0.6,
      6,
      { tone: "mid" },
      2,
      0.3,
    ),
    cyl(0, 6, 1.1, CENTRE_Z + STUB_R + 5.4, 2.2, { tone: "mid" }, 10),
    faceRule(9.1, -3, CENTRE_Z + STUB_R + 1, 6, 2.4),
  );
  return out.join("");
}
