import type { Kit } from "../kit/kit";
import type { Vec3 } from "../kit/types";
import { estop } from "./line-parts";

const chuteZAt = (x: number): number => 24 - ((x - 28) / 56) * 2.6;
const chuteDir: Vec3 = (() => {
  const len = Math.hypot(56, 2.6);
  return [56 / len, 0, -2.6 / len];
})();

export function chuteBack(K: Kit): string {
  const { G, P, S, cyl } = K;
  const out: string[] = [];
  for (const [px, py] of [
    [40, 8.2],
    [72, 8.2],
  ] as const)
    out.push(cyl(px, py, 0.9, 0, chuteZAt(px) - 2.2, { tone: "mid", crease: "none" }, 12));
  out.push(
    S(
      G.solidOf(
        [
          [0, 0.8],
          [57, 0.8],
        ],
        G.frameAlong([28, 8.2, 25], chuteDir),
        P,
      ),
      {
        tone: "mid",
        crease: "none",
      },
    ),
  );
  for (let x = 30; x <= 82; x += 3.5)
    out.push(
      S(
        G.solidOf(
          [
            [0, 0.9],
            [12.4, 0.9],
          ],
          G.frameAlong([x, 8.8, chuteZAt(x) - 0.9], [0, 1, 0]),
          P,
        ),
        {
          tone: "mid",
          crease: "none",
        },
      ),
    );
  return out.join("");
}

export function chuteFront(K: Kit): string {
  const { G, P, S, cyl, workpiece } = K;
  const out = [
    `<g class="sf-work" data-chute-part="">${workpiece({ x: -3.5, y: 10, w: 7, d: 10, r: 1 }, 24, 3.6)}</g>`,
  ];
  for (const [px, py] of [
    [40, 21.8],
    [72, 21.8],
  ] as const)
    out.push(cyl(px, py, 0.9, 0, chuteZAt(px) - 2.2, { tone: "mid", crease: "none" }, 12));
  out.push(
    S(
      G.solidOf(
        [
          [0, 0.8],
          [57, 0.8],
        ],
        G.frameAlong([28, 21.8, 25], chuteDir),
        P,
      ),
      {
        tone: "mid",
        crease: "none",
      },
    ),
  );
  return out.join("");
}

export function twoHandSvg(K: Kit, x: number, y: number): string {
  const { k, P, S, L, cyl } = K;
  const out = [
    `<path class="iso-halo sf-contact" d="${k.haloOf({ x: x - 4, y: y - 4, w: 8, d: 8, r: 4 }, 0, 0.5, P)}"/>`,
  ];
  out.push(
    cyl(x, y, 3.2, 0, 1, { tone: "lo" }, 20),
    cyl(x, y, 1.2, 1, 24, { tone: "mid", crease: "none" }, 12),
  );
  const box = { x: x - 11, y: y - 3, w: 22, d: 6, r: 1 };
  out.push(
    S(k.slabOf(box, 25, 4, P, 2, 0.4), {
      tone: "mid",
      inner: L(k.sideSeam(box, 26.4, P, 2), { tone: "faint" }),
    }),
  );
  for (const bx of [x - 7, x + 7])
    out.push(
      cyl(bx, y, 2.2, 29, 0.6, { tone: "mid" }, 18),
      `<g class="sf-green">${cyl(bx, y, 1.7, 29.6, 1.2, { tone: "mid" }, 18)}</g>`,
    );
  out.push(estop(K, x, y, 29));
  return out.join("");
}
