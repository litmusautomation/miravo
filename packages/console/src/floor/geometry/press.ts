import type { Kit } from "../kit/kit";
import type { Vec2 } from "../kit/types";
import { tube } from "./line-parts";
import { chuteBack, chuteFront, twoHandSvg } from "./press-parts";
import { faceDial } from "./util-parts";

const HYD_LINES = [
  [-5, 54, 93],
  [-1.8, 57.5, 101],
] as const;

export function pressSvg(K: Kit, id: string): string {
  const { k, G, P, at, S, L, D, slab, cyl, hmi, andon, dial, screws, faceRule, front, workpiece } =
    K;
  const out: string[] = [];
  const hpu = { x: 34, y: -28, w: 26, d: 30, r: 1.6 };
  out.push(
    S(k.slabOf(hpu, 0, 22, P, 3, 0.6), {
      tone: "mid",
      inner: L(k.sideSeam(hpu, 4, P, 3), { tone: "faint" }),
    }),
  );
  out.push(
    `<g transform="${front(hpu.y + hpu.d)}"><path class="sf-hmi" d="M48 -19H51V-4H48Z"/><path class="sf-oil" data-oil="48,4,51,19" d=""/><path class="iso-line" data-tone="lo" d="M48 -19H51V-4H48Z"/></g>`,
  );
  out.push(faceRule(hpu.y + hpu.d, 36, 12, 12, 5));
  out.push(faceDial(front(hpu.y + hpu.d), "press", 42, 7, 4.2));
  const FH = G.frameAlong([37, -13, 29.4], [1, 0, 0]);
  out.push(slab({ x: 38, y: -18, w: 12, d: 10, r: 1 }, 22, 2, { tone: "lo" }, 2, 0));
  out.push(
    S(
      G.solidOf(
        [
          [0, 4.6],
          [0.5, 5.2],
          [12, 5.2],
          [12.5, 4.6],
        ],
        FH,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(G.ribsOf(FH, 0.5, 12, 5.2, 14, P, { fade: [0.1, 0.55], seams: true }), {
          tone: "lo",
        }),
      },
    ),
  );
  out.push(
    S(G.disc(12.5, 16, 3.4, FH, P), { tone: "mid" }),
    S(G.disc(16, 21, 4.2, FH, P), { tone: "mid" }),
  );
  out.push(cyl(55, -22, 2, 22, 3, { tone: "mid" }, 14));
  // FRL (air filter-regulator) beside the HPU: the air line from the compressor lands on its back, a nipple feeds the
  // clamp valves through a port on the HPU's side. The nipple first: its end runs into the FRL body, which draws over it.
  out.push(
    S(G.disc(0, 0.8, 1.8, G.frameAlong([60, -19, 15.5], [1, 0, 0]), P), { tone: "mid" }),
    tube(
      K,
      [
        [60.8, -19, 15.5],
        [66.8, -19, 15.5],
      ],
      0.8,
      "mid",
      2.2,
      "air",
      [false, false],
    ),
  );
  out.push(slab({ x: 64, y: -24, w: 12, d: 10, r: 1 }, 0, 6, { tone: "mid" }, 2, 0.3));
  out.push(
    cyl(
      70,
      -19,
      2.6,
      6,
      8,
      { tone: "mid", inner: L(k.sideArc(70, -19, 2.6, 9, P, 16), { tone: "faint" }) },
      20,
    ),
    cyl(70, -19, 3.2, 14, 4, { tone: "mid" }, 20),
  );
  out.push(dial("frl", 70, -19, 18, 3));
  out.push(slab({ x: -30, y: -12, w: 60, d: 54, r: 3 }, 0, 16, { tone: "mid" }, 3, 1));
  out.push(slab({ x: -22, y: -4, w: 44, d: 38, r: 1.5 }, 16, 3, { tone: "lo" }, 3, 0.4));
  out.push(
    screws(
      [
        [-20.4, -2.4],
        [20.4, -2.4],
        [-20.4, 32.4],
        [20.4, 32.4],
      ],
      19,
    ),
  );
  out.push(slab({ x: -18, y: -3.5, w: 36, d: 37, r: 1.2 }, 19, 2.5, { tone: "mid" }, 2, 0.4));
  for (const px of [-14.5, 14.5])
    out.push(cyl(px, -0.5, 1.3, 21.5, 11.5, { tone: "mid", crease: "none" }, 14));
  out.push(slab({ x: -10, y: 6, w: 20, d: 18, r: 1 }, 21.5, 2.5, { tone: "mid" }, 2, 0.4));
  out.push(
    L(k.planOutline({ x: -4.4, y: 9.1, w: 8.8, d: 11.8, r: 1.2 }, 24, P, 3), { tone: "lo" }),
  );
  out.push(
    `<g class="sf-work" data-work="press">${workpiece({ x: -3.5, y: 10, w: 7, d: 10, r: 1 }, 24, 5)}</g>`,
    `<g class="sf-fx" data-fx-slot="${id}"></g>`,
  );
  for (const px of [-24, 24])
    out.push(cyl(px, -6, 3.2, 19, 73, { tone: "mid", crease: "none" }, 20));
  out.push(slab({ x: -36, y: 11, w: 3, d: 8, r: 0.5 }, 0, 23, { tone: "lo" }, 2, 0.2));
  out.push(slab({ x: -16, y: 11, w: 3, d: 8, r: 0.5 }, 21.5, 1.5, { tone: "lo" }, 2, 0));
  out.push(slab({ x: -38, y: 9, w: 28, d: 12, r: 0.6 }, 23, 1, { tone: "mid" }, 2, 0.2));
  out.push(slab({ x: -50, y: 2.6, w: 4, d: 4.8, r: 0.6 }, 0, 29, { tone: "mid" }, 2, 0.3));
  out.push(
    slab(
      { x: -50, y: 3.4, w: 46, d: 3.2, r: 1 },
      25.6,
      2.8,
      { tone: "mid", inner: L(k.lineOnTop([-48, 5], [-6, 5], 28.4, P), { tone: "faint" }) },
      2,
      0.3,
    ),
  );
  out.push(
    slab({ x: -51, y: 3, w: 2.4, d: 4, r: 0.4 }, 25, 4, { tone: "mid" }, 2, 0),
    slab({ x: -5, y: 3, w: 2.4, d: 4, r: 0.4 }, 25, 4, { tone: "mid" }, 2, 0),
  );
  out.push(
    `<g data-move="loader">${slab({ x: -48.6, y: 2.8, w: 5, d: 4.4, r: 0.6 }, 26.2, 3.6, { tone: "mid" }, 2, 0.3)}${slab({ x: -46.4, y: 6.6, w: 1.6, d: 13, r: 0.4 }, 24.4, 3.4, { tone: "mid" }, 2, 0.2)}</g>`,
  );
  out.push(
    `<g class="sf-work" data-push-part="">${workpiece({ x: -3.5, y: 10, w: 7, d: 10, r: 1 }, 24, 5)}</g>`,
  );
  out.push(slab({ x: -27, y: -3, w: 6, d: 6.6, r: 0.6 }, 33, 2.8, { tone: "mid" }, 2, 0.3));
  out.push(slab({ x: 31.4, y: 3.2, w: 3.6, d: 3.6, r: 0.6 }, 0, 33, { tone: "mid" }, 2, 0.3));
  out.push(
    slab(
      { x: -28, y: 3.6, w: 62, d: 2.8, r: 1 },
      33,
      2.8,
      { tone: "mid", inner: L(k.lineOnTop([-26, 5], [32, 5], 35.8, P), { tone: "faint" }) },
      2,
      0.3,
    ),
  );
  out.push(
    slab({ x: -29, y: 3.2, w: 2.4, d: 3.6, r: 0.4 }, 32.4, 4, { tone: "mid" }, 2, 0),
    slab({ x: 33, y: 3.2, w: 2.4, d: 3.6, r: 0.4 }, 32.4, 4, { tone: "mid" }, 2, 0),
  );
  const paddle =
    slab({ x: -24, y: 7, w: 1.6, d: 1.8, r: 0.3 }, 24.4, 11.6, { tone: "mid" }, 2, 0) +
    slab({ x: -24, y: 8.6, w: 1.6, d: 12.8, r: 0.4 }, 24.4, 6, { tone: "mid" }, 2, 0.2);
  out.push(
    `<g data-move="unloader">${slab({ x: -26, y: 3, w: 5, d: 4, r: 0.6 }, 32.6, 4, { tone: "mid" }, 2, 0.3)}${slab({ x: -25, y: 7, w: 3, d: 2, r: 0.4 }, 33, 3.4, { tone: "lo" }, 2, 0)}<g data-lift="">${paddle}</g></g>`,
  );
  out.push(chuteBack(K));
  out.push(
    `<g class="sf-work" data-pull-part="">${workpiece({ x: -3.5, y: 10, w: 7, d: 10, r: 1 }, 24, 3.6)}</g>`,
  );
  out.push(chuteFront(K));
  for (const px of [-14.5, 14.5])
    out.push(cyl(px, 30.5, 1.3, 21.5, 11.5, { tone: "mid", crease: "none" }, 14));
  const ram = [
    ...[-24, 24].map((px) => cyl(px, -6, 4.6, 76, 8, { tone: "mid" }, 28)),
    ...[-14.5, 14.5].map((px) => cyl(px, -0.5, 2.2, 65, 11, { tone: "mid" }, 18)),
    slab({ x: -4.4, y: 9.1, w: 8.8, d: 11.8, r: 1.2 }, 70, 2, { tone: "hi", lit: true }, 2, 0.2),
    slab({ x: -12, y: 4, w: 24, d: 22, r: 1 }, 72, 4, { tone: "mid" }, 2, 0.4),
    ...[-14.5, 14.5].map((px) => cyl(px, 30.5, 2.2, 65, 11, { tone: "mid" }, 18)),
    slab({ x: -19, y: -4, w: 38, d: 36, r: 2 }, 76, 8, { tone: "mid" }, 3, 0.6),
    screws(
      [
        [-15, 0],
        [15, 0],
        [-15, 28],
        [15, 28],
      ],
      84,
    ),
  ].join("");
  out.push(`<g data-move="press-ram">${ram}</g>`);
  // column above each sleeve, redrawn live so the sleeve's top never paints over its own column
  out.push(`<g data-colstub="-24,-6"></g><g data-colstub="24,-6"></g>`);
  out.push(`<g data-rod="press"></g>`);
  for (const px of [-24, 24])
    out.push(cyl(px, 36, 3.2, 19, 73, { tone: "mid", crease: "none" }, 20));
  out.push(
    `<g data-move="press-ram">${[-24, 24].map((px) => cyl(px, 36, 4.6, 76, 8, { tone: "mid" }, 28)).join("")}</g>`,
  );
  out.push(`<g data-colstub="-24,36"></g><g data-colstub="24,36"></g>`);
  out.push(slab({ x: -30, y: -12, w: 60, d: 54, r: 3 }, 92, 14, { tone: "mid" }, 3, 1));
  out.push(
    screws(
      [
        [-24, -6],
        [24, -6],
        [-24, 36],
        [24, 36],
      ],
      106,
    ),
  );
  out.push(
    cyl(
      0,
      15,
      12,
      106,
      22,
      {
        tone: "mid",
        inner: L(k.sideArc(0, 15, 12, 110, P, 40) + k.sideArc(0, 15, 12, 124, P, 40), {
          tone: "faint",
        }),
      },
      48,
    ),
  );
  out.push(cyl(0, 15, 13, 128, 3, { tone: "mid" }, 48));
  out.push(
    D(G.dotsOf(G.frameAlong([0, 15, 131], [0, 0, 1]), 0, 10.6, 8, P, { all: true }), {
      size: 0.45,
    }),
  );
  out.push(cyl(0, 15, 3, 131, 2, { tone: "mid" }, 16));
  out.push(andon(id, -24, -6, 106));
  for (const [py, , pz] of HYD_LINES)
    out.push(S(G.disc(0, 1.2, 2.4, G.frameAlong([30, py, pz], [1, 0, 0]), P), { tone: "mid" }));
  for (const [py, px, pz] of HYD_LINES)
    out.push(
      cyl(px, py, 2.1, 22, 0.9, { tone: "mid" }, 16),
      tube(
        K,
        [
          [px, py, 22.9],
          [px, py, pz],
          [31.2, py, pz],
        ],
        1.3,
        "mid",
        5,
        "hyd",
      ),
    );
  out.push(hmi(id, 42, -24, 16, 2.4, 14));
  const zone = { x0: -28, x1: 28, y0: 48.6, y1: 53 };
  const hatch: string[] = [];
  for (let c = zone.x0 - (zone.y1 - zone.y0); c < zone.x1; c += 3) {
    const a: [number, number] = [Math.max(zone.x0, c), 0];
    const b: [number, number] = [Math.min(zone.x1, c + (zone.y1 - zone.y0)), 0];
    a[1] = zone.y1 - (a[0] - c);
    b[1] = zone.y1 - (b[0] - c);
    hatch.push(k.lineOnTop(a, b, 0, P));
  }
  out.push(
    L(hatch.join(""), { className: "sf-hatch" }),
    L(
      k.onTop(
        [
          [zone.x0, zone.y0],
          [zone.x1, zone.y0],
          [zone.x1, zone.y1],
          [zone.x0, zone.y1],
        ],
        0,
        P,
        true,
      ),
      { className: "sf-hatch-edge" },
    ),
  );
  for (const cx of [-31, 29]) {
    out.push(slab({ x: cx, y: 44.4, w: 2.6, d: 2.6, r: 0.5 }, 0, 60, { tone: "mid" }, 2, 0.2));
    out.push(slab({ x: cx - 0.4, y: 44, w: 3.4, d: 3.4, r: 0.6 }, 0, 1.2, { tone: "lo" }, 2, 0));
  }
  out.push(twoHandSvg(K, -44, 47));
  const beams: string[] = [];
  for (let i = 0, z = 22; z <= 56; z += 3.4, i++)
    beams.push(
      `<path class="sf-beam" data-beam="${i}" d="${k.segment([-28.4, 45.7, z], [29, 45.7, z], P)}"/>`,
    );
  const leds: Vec2[] = [];
  for (let z = 22; z <= 56; z += 3.4) leds.push(at([-28.4, 45.7, z]));
  out.push(
    `<g class="sf-curtain">${beams.join("")}${leds.map(([x, y]) => `<circle class="sf-led" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="0.55"/>`).join("")}</g>`,
  );
  return out.join("");
}
