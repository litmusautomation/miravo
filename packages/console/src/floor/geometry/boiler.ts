import type { Kit } from "../kit/kit";
import type { MeridianPoint } from "../kit/lathe-core";
import type { Plan, Vec3 } from "../kit/types";
import { hcyl } from "./patch-parts";

const AXIS_Z = 26;
const SHELL_R = 20;
const SHELL_X0 = -58;
const SHELL_LEN = 98;
const STACK: Vec3 = [-48, 0, 112];
const STACK_R = 6;

export const BOILER_SUPPLY: Vec3 = [22, 0, AXIS_Z + SHELL_R + 8];
export const BOILER_RETURN: Vec3 = [-26, 0, AXIS_Z + SHELL_R + 8];
export const BOILER_PLAN: Plan = { x: -64, y: -24, w: 140, d: 52, r: 3 };

export const BOILER_STACK_TOP: Vec3 = STACK;
const BURNER_X1 = SHELL_X0 + SHELL_LEN + 26.6;
/** The burner's gas inlet flange face, when the boiler is drawn with its gas train nozzle. */
export const BOILER_GAS_IN: Vec3 = [BURNER_X1 + 6, 0, AXIS_Z + 2];

/**
 * `id` binds the HMI and the pressure dial. `dialFull` is the pressure (bar) at full scale.
 * `flueTop` is the height (local) of the top of a flue the layout carries on from the stack:
 * the stack then stays open at its flange and the plume rises from `flueTop`. `gasNozzle` adds the
 * burner's gas inlet nozzle at `BOILER_GAS_IN` for a layout that pipes gas to it.
 */
export function boilerSvg(
  K: Kit,
  id: string,
  dialFull: number,
  flueTop?: number,
  gasNozzle = false,
): string {
  const { k, G, P, at, S, L, D, slab, cyl, hmi, screws, dial, faceRule } = K;
  const out: string[] = [];

  out.push(slab({ x: -62, y: -22, w: 136, d: 44, r: 2 }, 0, 4, { tone: "lo" }, 3, 0.4));
  out.push(screws(k.corners({ x: -62, y: -22, w: 136, d: 44 }, 2.6), 4));
  for (const sx of [-40, 22]) {
    out.push(slab({ x: sx - 5, y: -16, w: 10, d: 32, r: 1 }, 4, 10, { tone: "mid" }, 2, 0.4));
  }

  const [sx, sy, sTop] = STACK;
  out.push(
    cyl(sx, sy, STACK_R + 1.2, AXIS_Z + 8, 4, { tone: "mid" }, 28),
    cyl(
      sx,
      sy,
      STACK_R,
      AXIS_Z + 12,
      sTop - AXIS_Z - 14,
      {
        tone: "mid",
        inner: L(
          [0.3, 0.6]
            .map((f) => k.sideArc(sx, sy, STACK_R, AXIS_Z + 12 + (sTop - AXIS_Z) * f, P, 24))
            .join(""),
          { tone: "faint" },
        ),
      },
      28,
    ),
    cyl(sx, sy, STACK_R + 1.4, sTop - 2, 2, { tone: "mid" }, 28),
    flueTop === undefined
      ? `<path class="sf-void" d="${k.pathOf(
          k.circleRing(sx, sy, STACK_R - 0.8, 28).map(([a, b]) => at([a, b, sTop])),
          true,
        )}"/>`
      : "",
  );

  const F = G.frameAlong([SHELL_X0, 0, AXIS_Z], [1, 0, 0]);
  const prof: MeridianPoint[] = [
    [0, 0],
    [0.8, 9, 1],
    [2.4, 15, 1],
    [4.4, 18.6, 1],
    [7, SHELL_R],
    [SHELL_LEN - 1.4, SHELL_R],
    [SHELL_LEN - 0.6, SHELL_R - 0.8, 1],
    [SHELL_LEN, 0],
  ];
  const bands = [16, 34, 52, 70, 88].map((s) => G.arcOf(F, s, SHELL_R, P)).join("");
  out.push(S(G.solidOf(prof, F, P), { tone: "mid", inner: L(bands, { tone: "faint" }) }));
  out.push(
    slab({ x: -8, y: SHELL_R - 1.4, w: 16, d: 1.4, r: 0.3 }, AXIS_Z - 3, 6, { tone: "lo" }, 2, 0),
  );

  for (const [nx, , nz] of [BOILER_RETURN, BOILER_SUPPLY]) {
    out.push(
      cyl(nx, 0, 3.4, AXIS_Z + SHELL_R - 2, nz - AXIS_Z - SHELL_R + 0.4, { tone: "mid" }, 20),
    );
    out.push(cyl(nx, 0, 5.4, nz - 1.6, 1.6, { tone: "mid" }, 24));
  }
  for (const vx of [-4, 4]) {
    out.push(
      cyl(vx, -6, 2, AXIS_Z + SHELL_R - 1, 5, { tone: "mid" }, 14),
      cyl(vx, -6, 1.2, AXIS_Z + SHELL_R + 4, 4, { tone: "mid" }, 12),
      cyl(vx, -6, 2.2, AXIS_Z + SHELL_R + 8, 1.4, { tone: "mid" }, 14),
    );
  }
  out.push(cyl(8, 8, 1, AXIS_Z + SHELL_R - 2, 7, { tone: "mid", crease: "none" }, 12));
  out.push(dial(id, 8, 8, AXIS_Z + SHELL_R + 5, 5));

  const FB = G.frameAlong([SHELL_X0 + SHELL_LEN, 0, AXIS_Z], [1, 0, 0]);
  out.push(
    S(G.disc(0, 3, 12, FB, P), { tone: "mid" }),
    S(G.disc(3, 4.6, 14, FB, P), { tone: "mid" }),
  );
  out.push(D(G.dotsOf(FB, 4.6, 12.6, 10, P, { all: true }), { size: 0.4 }));
  const bx = SHELL_X0 + SHELL_LEN + 4.6;
  out.push(slab({ x: bx, y: -10, w: 22, d: 20, r: 2 }, AXIS_Z - 12, 22, { tone: "mid" }, 3, 0.5));
  if (gasNozzle) {
    const [gx, gy, gz] = BOILER_GAS_IN;
    out.push(
      hcyl(K, "x", [BURNER_X1, gy, gz], 1.4, gx - BURNER_X1, { tone: "mid" }),
      hcyl(K, "x", [gx - 1, gy, gz], 2.4, 1, { tone: "mid" }),
    );
  }
  out.push(cyl(bx + 14, -1, 7, AXIS_Z + 10, 5, { tone: "mid" }, 28));
  out.push(L(k.ring(bx + 14, -1, 4.4, AXIS_Z + 15, P, 28), { tone: "lo" }));
  out.push(cyl(bx + 6, -13, 1.4, 4, AXIS_Z - 6, { tone: "mid", crease: "none" }, 12));
  out.push(
    slab({ x: bx + 3, y: -16, w: 6, d: 6, r: 0.8 }, AXIS_Z - 14, 5, { tone: "mid" }, 2, 0.3),
  );
  const WX = bx + 11;
  const WZ = AXIS_Z - 1;
  const FW = G.frameAlong([WX, 10, WZ], [0, 1, 0]);
  out.push(S(G.disc(0, 0.8, 5.4, FW, P), { tone: "mid" }));
  out.push(D(G.dotsOf(FW, 0.8, 4.6, 6, P, { all: true }), { size: 0.3 }));
  const ring = (r: number) =>
    k.pathOf(
      k.circleRing(WX, WZ, r, 24).map(([u, z]) => at([u, 10.8, z])),
      true,
    );
  out.push(
    `<path class="bl-window" d="${ring(3.6)}"/>`,
    `<path class="bl-flame" data-flame="${WX},10,${WZ}" data-plume="${sx},${sy},${flueTop ?? sTop}" data-dial-full="${dialFull}" d="${ring(2.5)}"/>`,
    L(ring(3.6), { tone: "lo" }),
  );

  const FC = G.frameAlong([-34, 16, 9], [1, 0, 0]);
  out.push(
    S(
      G.solidOf(
        [
          [0, 4.4],
          [0.6, 5],
          [14, 5],
          [14.6, 4.4],
        ],
        FC,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(G.ribsOf(FC, 1, 13, 5, 12, P, { fade: [0.1, 0.55] }), { tone: "lo" }),
      },
    ),
  );
  out.push(S(G.disc(15, 19, 6.4, FC, P), { tone: "mid" }));
  out.push(
    `<path class="iso-line" data-tone="lo" data-spin="circ" data-shaft="-34,16,9" data-radius="3" data-span="-19.4,-19" d=""/>`,
  );

  out.push(slab({ x: 30, y: 22, w: 30, d: 6, r: 1 }, 0, 30, { tone: "mid" }, 2, 0.4));
  out.push(hmi(id, 28, 32, 58, 12, 28));
  out.push(faceRule(28, 32, 4, 20, 2.4));
  return out.join("");
}
