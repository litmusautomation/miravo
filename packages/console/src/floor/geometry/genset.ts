/**
 * Diesel generator set on its belly-tank skid, drawn at a local origin (the centre of the skid on
 * the pad, z = 0): alternator with its terminal box and a controller panel on the west, the engine
 * with its starter, filters and an exhaust stack above, and the radiator with a pusher fan on the
 * east end, so the fan's guard and the finned core face the camera. The belly tank's fuel inlet and
 * the start-air inlet are flanged ports on the skid's south side that the layout pipes to. Hooks the genset driver animates:
 * `data-rfan` (fan hub and tip radius; also `data-stack`, `data-coolant` and `data-cap` anchors),
 * `data-fuel` (belly tank sight glass) and the panel lamps `data-glamp="bat" | "tc"`.
 */
import type { Kit } from "../kit/kit";
import type { MeridianPoint } from "../kit/lathe-core";
import type { Plan, Vec3 } from "../kit/types";

export const GEN_PLAN: Plan = { x: -64, y: -25, w: 128, d: 50, r: 2 };
const SKID = 18;
const SKID_Y = 23;
const NOZZLE_FACE = 4.3;
const FUEL_X = -24;
const FUEL_Z = 6;
const AIR_X = 8;
const AIR_Z = 40;
const STARTER_END = 24.1;
export const GEN_FUEL_R = 2;
export const GEN_FUEL_FACE: Vec3 = [FUEL_X, SKID_Y + 0.5 + NOZZLE_FACE, FUEL_Z];
export const GEN_AIR_R = 1.6;
export const GEN_AIR_FACE: Vec3 = [AIR_X, STARTER_END - 0.5 + NOZZLE_FACE, AIR_Z];
const STACK_TOP = 126;

export function gensetSvg(K: Kit, id: string): string {
  const { k, G, P, at, S, L, D, slab, cyl, hmi, andon, screws, faceRule } = K;
  const out: string[] = [];
  const front = (y: number) => K.front(y);

  const skid: Plan = { x: -62, y: -SKID_Y, w: 124, d: SKID_Y * 2, r: 2 };
  out.push(slab(skid, 0, SKID, { tone: "mid" }, 3, 0.6));
  out.push(
    L(k.sideSeam(skid, 4.6, P, 3), { tone: "faint" }),
    L(k.planOutline(k.insetPlan(skid, 2.4), SKID, P, 3), { tone: "faint" }),
  );
  out.push(
    screws(
      [-56, -38, -20, 2, 20, 38, 56].map((x): [number, number] => [x, SKID_Y - 1.4]),
      SKID,
    ),
  );
  for (const [lx, ly] of [
    [-58.5, -19.5],
    [58.5, -19.5],
    [-58.5, 19.5],
    [58.5, 19.5],
  ] as const)
    out.push(cyl(lx, ly, 1.7, SKID, 2.6, { tone: "mid" }, 12));
  out.push(slab({ x: 2, y: SKID_Y, w: 12, d: 1.6, r: 0.6 }, 1, 11, { tone: "mid" }, 2, 0.3));
  out.push(
    slab({ x: 5.4, y: SKID_Y + 1.6, w: 5.2, d: 0.6, r: 0.4 }, 2, 9.6, { tone: "lo" }, 2, 0.2),
  );
  out.push(
    `<g transform="${front(SKID_Y + 2.3)}"><path class="tk-glass" d="M6.4 -10.6H9.6V-2.6H6.4Z"/>` +
      `<path class="tk-level" data-fuel="6.4,9.6,2.6,10.6" d=""/>` +
      `<path class="iso-line" data-tone="mid" d="M10.2 -2.6H11.6M10.2 -4.6H11M10.2 -6.6H11.6M10.2 -8.6H11M10.2 -10.6H11.6M4.4 -2.6H5.6M4.4 -6.6H5.6M4.4 -10.6H5.6"/>` +
      `<g class="iso-dots" data-tone="mid"><circle cx="3.6" cy="-2" r="0.45"/><circle cx="12.4" cy="-2" r="0.45"/><circle cx="3.6" cy="-11" r="0.45"/><circle cx="12.4" cy="-11" r="0.45"/></g></g>`,
  );
  out.push(
    slab(
      { x: FUEL_X - 5, y: SKID_Y, w: 10, d: 1.4, r: 0.5 },
      FUEL_Z - 5,
      10,
      { tone: "mid" },
      2,
      0.2,
    ),
  );
  const FN = G.frameAlong([FUEL_X, SKID_Y + 0.5, FUEL_Z], [0, 1, 0]);
  out.push(
    S(G.disc(0, 4.4, GEN_FUEL_R + 0.5, FN, P), { tone: "mid" }),
    S(G.disc(3, 4.8, GEN_FUEL_R + 2, FN, P), { tone: "mid" }),
  );

  const ax = -60;
  const alt = 34;
  const az = 36;
  const FA = G.frameAlong([ax, 0, az], [1, 0, 0]);
  const prof: MeridianPoint[] = [
    [0, 0],
    [1, 10, 1],
    [3, 13.5, 1],
    [6, 15, 1],
    [alt - 6, 15, 1],
    [alt - 3, 13.5, 1],
    [alt - 1, 10, 1],
    [alt, 0],
  ];
  for (const fx of [ax + 6, ax + alt - 12])
    out.push(
      slab(
        { x: fx, y: -13, w: 6, d: 26, r: 0.6 },
        SKID,
        az - 15 - SKID + 1,
        { tone: "lo" },
        2,
        0.2,
      ),
    );
  out.push(
    S(G.solidOf(prof, FA, P), {
      tone: "mid",
      inner: k.fadedSvg(G.ribsOf(FA, 7, alt - 7, 15, 26, P, { fade: [0.1, 0.55], seams: true }), {
        tone: "lo",
      }),
    }),
  );
  out.push(S(G.disc(-1.6, 0, 10, FA, P), { tone: "lo" }));
  out.push(slab({ x: ax + 8, y: -6, w: 14, d: 12, r: 1 }, az + 14.4, 8, { tone: "mid" }, 2, 0.3));
  out.push(
    screws(k.corners({ x: ax + 8, y: -6, w: 14, d: 12 }, 1.8), az + 22.4),
    cyl(ax + 11, 0, 1.3, az + 22.4, 2.4, { tone: "mid" }, 12),
    cyl(ax + 15, 0, 1.3, az + 22.4, 2.4, { tone: "mid" }, 12),
    cyl(ax + 19, 0, 1.3, az + 22.4, 2.4, { tone: "mid" }, 12),
  );

  out.push(slab({ x: -26, y: -17, w: 62, d: 34, r: 1.5 }, SKID, 18, { tone: "mid" }, 3, 0.5));
  out.push(slab({ x: -24, y: -15, w: 58, d: 30, r: 1.5 }, SKID + 18, 18, { tone: "mid" }, 3, 0.5));
  out.push(
    L(k.sideSeam({ x: -26, y: -17, w: 62, d: 34, r: 1.5 }, SKID + 9, P, 3), { tone: "faint" }),
  );
  out.push(slab({ x: -20, y: -9, w: 50, d: 18, r: 1 }, SKID + 36, 5, { tone: "lo" }, 2, 0.4));
  out.push(
    screws(
      [-16, -6, 4, 14, 24].flatMap((x): [number, number][] => [
        [x, -7],
        [x, 7],
      ]),
      SKID + 41,
    ),
  );
  out.push(slab({ x: 36, y: -14, w: 4, d: 28, r: 1 }, SKID + 2, 30, { tone: "lo" }, 2, 0.3));
  const ribs: string[] = [];
  for (let x = -22; x <= 32; x += 4.5)
    ribs.push(k.segment([x, 17, SKID + 20], [x, 17, SKID + 34], P));
  out.push(L(ribs.join(""), { tone: "faint" }));

  const ex: [number, number] = [28, -8];
  const [exX, exY] = ex;
  for (const lx of [exX - 7.5, exX + 7.5])
    out.push(cyl(lx, exY, 1, SKID + 36, 70 - SKID - 36 + 1, { tone: "mid", crease: "none" }, 10));
  out.push(
    cyl(exX, exY, 6, SKID + 36, 8, { tone: "mid" }, 24),
    cyl(exX, exY, 3.4, SKID + 44, 8.4, { tone: "mid", crease: "none" }, 16),
  );
  for (let z = SKID + 46; z < 66; z += 2.2)
    out.push(cyl(exX, exY, 3.9, z, 1.1, { tone: "mid" }, 16));
  out.push(
    cyl(exX, exY, 5.2, 66, 1.6, { tone: "mid" }, 20),
    cyl(
      exX,
      exY,
      8.5,
      70,
      30,
      {
        tone: "mid",
        inner: L(k.sideArc(exX, exY, 8.5, 82, P, 24) + k.sideArc(exX, exY, 8.5, 90, P, 24), {
          tone: "faint",
        }),
      },
      32,
    ),
    cyl(exX, exY, 9.4, 69.4, 1.4, { tone: "mid" }, 28),
    cyl(exX, exY, 9.4, 99.2, 1.4, { tone: "mid" }, 28),
    cyl(exX, exY, 4, 100.6, STACK_TOP - 100.6 - 2, { tone: "mid" }, 20),
    cyl(exX, exY, 5.2, STACK_TOP - 2, 1.2, { tone: "mid" }, 20),
    cyl(exX, exY, 3, STACK_TOP - 0.8, 1, { tone: "lo" }, 16),
  );
  out.push(
    screws(
      [0, 1, 2, 3, 4, 5].map((i): [number, number] => [
        exX + Math.cos(i * 1.047) * 7.8,
        exY + Math.sin(i * 1.047) * 7.8,
      ]),
      100.6,
    ),
  );

  for (const fx of [-19, -11, -3])
    out.push(
      cyl(fx, 19.6, 2.6, SKID + 3, 13, { tone: "mid" }, 16),
      cyl(fx, 19.6, 2.1, SKID + 16, 1.2, { tone: "lo" }, 14),
    );
  const FS = G.frameAlong([AIR_X, 15, AIR_Z], [0, 1, 0]);
  out.push(
    S(G.disc(0, 7.5, 4.4, FS, P), { tone: "mid" }),
    S(G.disc(7.5, STARTER_END - 15, 3.2, FS, P), { tone: "lo" }),
  );
  const FA2 = G.frameAlong([AIR_X, STARTER_END - 0.5, AIR_Z], [0, 1, 0]);
  out.push(
    S(G.disc(0, 4.4, GEN_AIR_R + 0.5, FA2, P), { tone: "mid" }),
    S(G.disc(3, 4.8, GEN_AIR_R + 2, FA2, P), { tone: "mid" }),
  );

  const px0 = -58;
  const px1 = -36;
  const py = 19.5;
  out.push(
    slab({ x: px0, y: 15, w: px1 - px0, d: py - 15, r: 0.8 }, SKID, 30, { tone: "mid" }, 2, 0.3),
  );
  out.push(hmi(id, py + 0.2, px0 + 2, px1 - 2, SKID + 9, SKID + 25));
  out.push(faceRule(py + 0.2, px0 + 2, SKID + 26.5, 11, 2.6));
  for (const [name, lx] of [
    ["bat", px0 + 4],
    ["tc", px0 + 9],
  ] as const) {
    const [sx, sy] = at([lx, py + 0.4, SKID + 5]);
    out.push(
      `<circle class="sf-gled" data-glamp="${name}" data-s="" cx="${sx.toFixed(2)}" cy="${sy.toFixed(2)}" r="0.9"/>`,
    );
  }
  out.push(andon(id, (px0 + px1) / 2, 17.5, SKID + 30));

  out.push(slab({ x: 39, y: -22, w: 14, d: 44, r: 1 }, SKID, 4, { tone: "lo" }, 2, 0.3));
  out.push(slab({ x: 40, y: -21, w: 12, d: 42, r: 0.6 }, SKID + 4, 40, { tone: "mid" }, 2, 0.3));
  const fins: string[] = [];
  for (let y = -19; y <= 19.2; y += 2.2)
    fins.push(k.segment([52, y, SKID + 6], [52, y, SKID + 42], P));
  out.push(L(fins.join(""), { tone: "faint" }));
  out.push(slab({ x: 39, y: -22, w: 14, d: 44, r: 1 }, SKID + 44, 6, { tone: "lo" }, 2, 0.3));
  out.push(
    cyl(46, 14, 2.4, SKID + 50, 3, { tone: "mid" }, 16),
    cyl(46, 14, 1.4, SKID + 53, 1.4, { tone: "lo" }, 12),
  );
  const FD = G.frameAlong([46, 0, SKID + 5], [0, 1, 0]);
  out.push(
    S(G.disc(21, 26.5, 1.1, FD, P), { tone: "mid" }),
    S(G.disc(25.4, 26.5, 1.8, FD, P), { tone: "mid" }),
  );
  const fanZ = SKID + 24;
  const fanR = 17;
  const FX = G.frameAlong([0, 0, fanZ], [1, 0, 0]);
  out.push(S(G.disc(52, 58, fanR + 2, FX, P), { tone: "mid" }));
  out.push(L(k.sideRing([55, 0, fanZ], fanR + 2, "x", P, 36), { tone: "faint" }));
  out.push(S(G.disc(57.6, 58, fanR - 0.6, FX, P), { tone: "lo" }));
  out.push(
    D(G.dotsOf(G.frameAlong([58, 0, fanZ], [1, 0, 0]), 0, fanR + 0.9, 12, P, { all: true }), {
      size: 0.4,
    }),
  );
  out.push(
    `<path class="gs-blade" data-rfan="58.4,0,${fanZ},${fanR - 1.2}" data-stack="${exX},${exY},${STACK_TOP}" data-coolant="46,26.5,${SKID + 4.4}" data-cap="46,14,${SKID + 54.4}" d=""/>`,
  );
  out.push(
    S(G.disc(58, 60.4, 3.6, FX, P), { tone: "mid" }),
    S(G.disc(60.2, 61, 1.8, FX, P), { tone: "lo" }),
  );
  const guard: string[] = [];
  for (const r of [7.5, 13, fanR - 0.6]) guard.push(k.sideRing([61.4, 0, fanZ], r, "x", P, 32));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    guard.push(
      k.segment(
        [61.4, Math.cos(a) * 3.6, fanZ + Math.sin(a) * 3.6],
        [61.4, Math.cos(a) * (fanR - 0.6), fanZ + Math.sin(a) * (fanR - 0.6)],
        P,
      ),
    );
  }
  out.push(L(guard.join(""), { tone: "mid" }));
  return out.join("");
}
