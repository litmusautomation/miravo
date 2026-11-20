import type { Kit } from "../kit/kit";

export function robotBaseSvg(K: Kit, x: number, y: number, id: string): string {
  const { k, G, P, D, L, slab, cyl, screws, andon } = K;
  const out = [
    `<path class="iso-halo sf-contact" d="${k.haloOf({ x: x - 10, y: y - 10, w: 20, d: 20, r: 10 }, 0, 0.5, P)}"/>`,
  ];
  out.push(slab({ x: x - 11, y: y - 11, w: 22, d: 22, r: 3 }, 0, 2.4, { tone: "lo" }, 3, 0.4));
  out.push(screws(k.corners({ x: x - 11, y: y - 11, w: 22, d: 22 }, 2.4), 2.4));
  out.push(cyl(x, y, 8.4, 2.4, 3, { tone: "mid" }, 40));
  out.push(
    D(G.dotsOf(G.frameAlong([x, y, 5.4], [0, 0, 1]), 0, 7, 10, P, { all: true }), { size: 0.4 }),
  );
  out.push(
    `<g class="sf-robot">${cyl(
      x,
      y,
      6.4,
      5.4,
      9,
      { tone: "mid", inner: L(k.sideArc(x, y, 6.4, 9, P, 32), { tone: "faint" }) },
      36,
    )}</g>`,
  );
  out.push(slab({ x: x - 9, y: y + 7, w: 6, d: 3, r: 0.6 }, 2.4, 5, { tone: "mid" }, 2, 0.3));
  out.push(andon(id, x + 8, y - 8, 2.4));
  return out.join("");
}
