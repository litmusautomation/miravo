import type { Kit } from "../kit/kit";
import { estop, tube } from "./line-parts";

/** `id` is the asset id the andon tower is bound to. */
export function cncSvg(K: Kit, id: string): string {
  const { k, G, P, S, L, slab, cyl, andon, screws, faceRule, workpiece } = K;
  const out: string[] = [];
  const base = { x: -304, y: -22, w: 74, d: 70, r: 3 };
  out.push(
    S(k.slabOf(base, 0, 12, P, 3, 0.8), {
      tone: "mid",
      inner: L(k.sideSeam(base, 3, P, 3), { tone: "faint" }),
    }),
  );
  out.push(faceRule(48, -298, 4.6, 20, 5.6));
  const col = { x: -296, y: -20, w: 32, d: 26, r: 2 };
  out.push(
    S(k.slabOf(col, 12, 90, P, 3, 0.8), {
      tone: "mid",
      inner: L([30, 34, 38, 42, 46, 50, 54, 58].map((z) => k.sideSeam(col, z, P, 3)).join(""), {
        tone: "faint",
      }),
    }),
  );
  const FC = G.frameAlong([-264, -8, 80], [1, 0, 0]);
  out.push(
    S(G.disc(0, 2, 12.4, FC, P), { tone: "mid" }),
    S(G.disc(2, 3.6, 11, FC, P), { tone: "mid" }),
    S(G.disc(3.6, 5, 3, FC, P), { tone: "mid" }),
  );
  out.push(`<g data-carousel="-260.4,-8,80,8.4"></g>`);
  out.push(andon(id, -290, -14, 102));
  out.push(slab({ x: -300, y: 14, w: 64, d: 30, r: 2 }, 12, 6, { tone: "mid" }, 3, 0.4));
  out.push(slab({ x: -302, y: 16, w: 68, d: 26, r: 1.5 }, 18, 4, { tone: "lo" }, 3, 0.4));
  out.push(
    L([21, 26, 31, 36].map((yy) => k.lineOnTop([-302, yy], [-234, yy], 22, P)).join(""), {
      tone: "faint",
    }),
  );
  out.push(slab({ x: -282, y: 20, w: 4, d: 18, r: 0.6 }, 22, 6, { tone: "mid" }, 2, 0.3));
  out.push(slab({ x: -258, y: 20, w: 4, d: 18, r: 0.6 }, 22, 6, { tone: "mid" }, 2, 0.3));
  out.push(cyl(-256, 40, 1.2, 24, 2, { tone: "mid" }, 12));
  out.push(
    `<g class="sf-work" data-work="cnc">${workpiece({ x: -276, y: 22, w: 16, d: 14, r: 1 }, 22, 8)}</g>`,
  );
  const head = [
    slab({ x: -280, y: 6, w: 28, d: 32, r: 3 }, 62, 18, { tone: "mid" }, 3, 0.8),
    cyl(-266, 18, 6.4, 80, 14, {
      tone: "mid",
      inner: k.fadedSvg(
        [82, 84, 86, 88, 90].map((z) => ({ d: k.sideArc(-266, 18, 6.4, z, P, 24), alpha: 0.7 })),
        { tone: "lo" },
      ),
    }),
    cyl(-266, 18, 4, 94, 1.6, { tone: "mid" }, 20),
    cyl(
      -266,
      30,
      7,
      50,
      12,
      { tone: "mid", inner: L(k.sideArc(-266, 30, 7, 56, P, 32), { tone: "faint" }) },
      36,
    ),
    cyl(-266, 30, 4.2, 44, 6, { tone: "mid", crease: "lo" }, 28),
    `<path class="iso-line" data-tone="lo" data-spin="cnc" d=""/>`,
    cyl(-266, 30, 1.5, 34, 10, { tone: "hi", lit: true, crease: "none" }, 14),
    `<g data-mist="-266,30,36"></g>`,
    cyl(-255, 34, 1.5, 60.4, 1.6, { tone: "mid" }, 12),
    tube(
      K,
      [
        [-255, 34, 60.6],
        [-255, 34, 52],
        [-261, 32, 41.5],
      ],
      0.8,
      "mid",
      4,
      "coolant",
      [false, true],
    ),
    cyl(-261.6, 32, 1.1, 40, 1.6, { tone: "mid" }, 10),
  ].join("");
  out.push(`<g data-move="cnc-head">${head}</g>`);
  out.push(slab({ x: -249, y: 23, w: 9, d: 12, r: 0.8 }, 22, 2, { tone: "mid" }, 2, 0.3));
  out.push(
    screws(
      [
        [-247.6, 24.4],
        [-241.4, 33.6],
      ],
      24,
    ),
  );
  out.push(
    `<g class="sf-part" data-nest="">${workpiece({ x: -248, y: 24, w: 7, d: 10, r: 1 }, 24, 5)}</g>`,
  );
  return out.join("");
}

/** Pendant on a post at the table's end, carrying the machine's HMI. `id` is the asset id. */
export function pendantSvg(K: Kit, id: string): string {
  const { slab, hmi, screws } = K;
  return [
    slab({ x: -226, y: 30, w: 4, d: 4, r: 0.8 }, 0, 36, { tone: "mid" }, 2, 0.3),
    slab({ x: -230, y: 34, w: 26, d: 6, r: 1 }, 30, 18, { tone: "mid" }, 2, 0.4),
    hmi(id, 40, -228, -206, 32, 47),
    screws(
      [
        [-228.6, 39.6],
        [-205.4, 39.6],
      ],
      47.4,
    ),
    estop(K, -217, 40, 48),
  ].join("");
}
