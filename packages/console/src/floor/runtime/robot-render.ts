import { depthOf, iso, lineOnTop, slabOf, solidSvg, translateAlong } from "@/floor/kit/iso";
import * as GL from "@/floor/kit/lathe";
import type { Vec3 } from "@/floor/kit/types";
import type { BeltState } from "./belts";
import { $, setAttr } from "./dom";
import { smooth } from "./math";
import { type RobotMotion, shoulderOf, solve } from "./robot-motion";
import type { FloorScene } from "./scene";
import { discPath, workpiece } from "./shapes";

interface RobotRender {
  draw(): void;
}

interface Item {
  readonly key: number;
  readonly x: number;
  readonly svg: string;
}

const steel = (svg: string): string => `<g class="sf-steel">${svg}</g>`;

export function createRobotRender(
  scene: FloorScene,
  m: RobotMotion,
  belts: readonly BeltState[],
): RobotRender {
  const { svg, P } = scene;
  const { spec: R, state: r } = m;
  const S0 = shoulderOf(R);
  const outer = $(svg, `[data-robot="${R.id}"]`);
  const late = R.late != null ? $(svg, `[data-robot-late="${R.id}"]`) : null;
  const nest = R.nestSel ? $(svg, R.nestSel) : null;
  const cncWork = $(svg, `[data-work="cnc"]`);
  const [pw, pd, ph] = R.part;
  const partAt = (at: Vec3): string =>
    workpiece({ x: at[0] - pw / 2, y: at[1] - pd / 2, w: pw, d: pd, r: 1 }, at[2] - ph, ph, P);

  function floorZ(x: number, y: number): number {
    if (Math.abs(x - R.pick[0]) < pw && Math.abs(y - R.pick[1]) < pd) return R.pick[2] - ph;
    const z = m.hooks.floorAt?.(x, y);
    if (z !== null && z !== undefined) return z;
    for (const b of belts) if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) return b.z;
    return 0;
  }

  function drawArm(): void {
    const { E, W, n, yaw } = solve(R, r.tip);
    const items: Item[] = [];
    const put = (centre: Vec3, markup: string, key?: number): void => {
      items.push({ key: key ?? depthOf(centre, P), x: centre[0], svg: markup });
    };
    const along = (a: Vec3, b: Vec3): Vec3 => GL.unit3(GL.sub3(b, a));
    const fz = floorZ(r.tip[0], r.tip[1]);
    const lift = r.tip[2] - (r.holding ? ph : 0) - fz;
    const op = 0.5 * Math.exp(-Math.max(0, lift) / 16);
    if (op > 0.03)
      put(
        [r.tip[0], r.tip[1], fz],
        `<path class="sf-shadow" style="opacity:${op.toFixed(2)}" d="${discPath([r.tip[0], r.tip[1]], (r.holding ? Math.max(pw, pd) * 0.5 : 2.6) + lift * 0.04, fz + 0.06, P, 24)}"/>`,
        -1e9,
      );
    const tz = 14.45;
    put(
      S0,
      `<path class="sf-j1" d="${lineOnTop([R.base[0] + Math.cos(yaw) * 2.2, R.base[1] + Math.sin(yaw) * 2.2], [R.base[0] + Math.cos(yaw) * 5.6, R.base[1] + Math.sin(yaw) * 5.6], tz, P)}"/>`,
      -1e8,
    );
    put(S0, solidSvg(GL.disc(-5.4, 5.4, 6.2, GL.frameAlong(S0, n), P), { tone: "mid" }));
    put(
      GL.add3(S0, GL.mul3(n, 5.6)),
      solidSvg(GL.disc(5.4, 6.4, 3.4, GL.frameAlong(S0, n), P), { tone: "mid" }),
    );
    const mid1 = GL.mul3(GL.add3(S0, E), 0.5);
    put(
      mid1,
      solidSvg(
        GL.solidOf(
          [
            [0, 3.6],
            [R.L1, 2.9],
          ],
          GL.frameAlong(S0, along(S0, E)),
          P,
        ),
        { tone: "mid" },
      ),
    );
    put(E, solidSvg(GL.disc(-4.2, 4.2, 4.4, GL.frameAlong(E, n), P), { tone: "mid" }));
    put(
      GL.mul3(GL.add3(E, W), 0.5),
      solidSvg(
        GL.solidOf(
          [
            [0, 2.7],
            [R.L2, 2.1],
          ],
          GL.frameAlong(E, along(E, W)),
          P,
        ),
        { tone: "mid" },
      ),
    );
    put(W, solidSvg(GL.disc(-3, 3, 2.8, GL.frameAlong(W, n), P), { tone: "mid" }));
    put(
      GL.add3(W, [0, 0, -1]),
      steel(
        solidSvg(
          GL.solidOf(
            [
              [0, 2.2],
              [1.6, 2.2],
            ],
            GL.frameAlong(GL.add3(W, [0, 0, -0.2]), [0, 0, -1]),
            P,
          ),
          { tone: "mid", crease: "lo" },
        ),
      ),
    );
    put(
      GL.add3(W, [0, 0, -3.6]),
      solidSvg(
        slabOf({ x: W[0] - 3, y: W[1] - 2.4, w: 6, d: 4.8, r: 0.8 }, W[2] - 5.6, 4, P, 2, 0.3),
        { tone: "mid" },
      ),
    );
    const [lx, ly] = iso([W[0] + 1.6, W[1] + 2.45, W[2] - 3.2], P);
    put(
      GL.add3(W, [0.5, 2.6, -3.2]),
      `<circle class="sf-gled" data-s="${r.holding ? "g" : r.step >= 0 ? "a" : ""}" cx="${lx.toFixed(2)}" cy="${ly.toFixed(2)}" r="0.42"/>`,
    );
    if (R.vacuum) {
      const z0 = W[2] - 5.6;
      const z1 = r.tip[2] + 0.8;
      put(
        [W[0], W[1], (z0 + z1) / 2],
        steel(
          solidSvg(
            GL.solidOf(
              [
                [0, 0.8],
                [z0 - z1, 0.8],
              ],
              GL.frameAlong([W[0], W[1], z0], [0, 0, -1]),
              P,
            ),
            { tone: "mid", crease: "none" },
          ),
        ),
      );
      put(
        [r.tip[0], r.tip[1], r.tip[2] + 0.4],
        solidSvg(
          GL.solidOf(
            [
              [0, 1.1],
              [0.8, 2.3],
            ],
            GL.frameAlong([r.tip[0], r.tip[1], z1], [0, 0, -1]),
            P,
          ),
          { tone: "lo" },
        ),
      );
    } else {
      const gap = pw / 2 + 0.6 + (1 - r.grip) * 1.8;
      put(
        GL.add3(W, [0, 0, -6.2]),
        steel(
          solidSvg(
            slabOf(
              { x: W[0] - gap - 1.2, y: W[1] - 1.6, w: 2 * gap + 2.4, d: 3.2, r: 0.6 },
              W[2] - 6.8,
              1.2,
              P,
              2,
              0.2,
            ),
            { tone: "mid" },
          ),
        ),
      );
      const fBot = r.tip[2] - ph * 0.7;
      for (const sgn of [-1, 1]) {
        const fx = W[0] + sgn * (gap + 0.6);
        put(
          [fx, W[1], (fBot + W[2] - 6.8) / 2],
          steel(
            solidSvg(
              slabOf(
                { x: fx - 0.6, y: W[1] - 1.6, w: 1.2, d: 3.2, r: 0.3 },
                fBot,
                W[2] - 6.8 - fBot,
                P,
                2,
              ),
              { tone: "mid", crease: "lo" },
            ),
          ),
        );
        put(
          [fx - sgn * 0.7, W[1], fBot + 1.2],
          solidSvg(
            slabOf(
              { x: fx - sgn * 0.6 - (sgn > 0 ? 0.35 : 0), y: W[1] - 1.3, w: 0.35, d: 2.6, r: 0.1 },
              fBot + 0.2,
              2,
              P,
              2,
            ),
            { tone: "lo", crease: "none" },
          ),
        );
      }
    }
    const side = (p: Vec3, k2: number): Vec3 => GL.add3(p, GL.mul3(n, k2));
    const cab = [
      side([S0[0], S0[1], 12], 6.9),
      side(S0, 6.6),
      side(GL.add3(S0, GL.mul3(along(S0, E), R.L1 * 0.5)), 3.9),
      side(E, 4.8),
      side(GL.add3(E, GL.mul3(along(E, W), 6)), 3.2),
    ];
    const pathOf3 = (pts: readonly Vec3[]): string =>
      pts
        .map((p, i) => {
          const [x, y] = iso(p, P);
          return `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
        })
        .join("");
    const cd = pathOf3(cab);
    const clips = [cab[2], cab[4]].map((p) => iso(p as Vec3, P));
    put(
      side(mid1, 5),
      `<path class="sf-cable" d="${cd}"/><path class="sf-cable-hi" d="${cd}"/>${clips.map(([x, y]) => `<circle class="sf-clip" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="0.9"/>`).join("")}`,
    );
    const hoseTop = side(GL.add3(E, GL.mul3(along(E, W), R.L2 * 0.72)), 2.6);
    for (const [k2, dz] of [
      [2.2, -2.2],
      [2.8, -3.8],
    ] as const) {
      const a = side(GL.add3(W, [0, 0, dz]), k2);
      const m2 = GL.add3(GL.mul3(GL.add3(a, hoseTop), 0.5), [0, 0, 1.8]);
      put(
        GL.add3(a, [0, 0, 2]),
        `<path class="sf-hose" d="${pathOf3([a, side(GL.add3(W, [0, 0, dz + 2.4]), k2 + 0.6), m2, hoseTop])}"/>`,
      );
    }
    if (r.holding) put(GL.add3(r.tip, [0, 0, -ph / 2]), partAt(r.tip));
    items.sort((a, b) => a.key - b.key);
    const over = (i: Item): boolean =>
      !!late && R.late !== undefined && i.x >= R.late && i.key > -1e8;
    if (late)
      late.innerHTML = items
        .filter(over)
        .map((i) => i.svg)
        .join("");
    if (outer)
      outer.innerHTML = items
        .filter((i) => !over(i))
        .map((i) => i.svg)
        .join("");
  }

  return {
    draw() {
      if (nest) {
        setAttr(nest, "data-on", r.onNest ? "" : null);
        setAttr(
          nest,
          "transform",
          r.eject !== undefined && r.eject < 1
            ? translateAlong(P, [-(1 - smooth(r.eject)) * 10, 0, 0])
            : null,
        );
        if (r.eject !== undefined && r.eject < 1) setAttr(cncWork, "data-on", null);
      }
      if (r.dirty) {
        drawArm();
        r.dirty = false;
      }
    },
  };
}
