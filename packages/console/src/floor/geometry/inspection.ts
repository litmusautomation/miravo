import type { Kit } from "../kit/kit";
import type { Vec2 } from "../kit/types";
import { estop } from "./line-parts";

const TOTE_W = 26;
const TOTE_D = 35;

function hull(pts: readonly Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly Vec2[]): Vec2[] => {
    const h: Vec2[] = [];
    for (const q of list) {
      while (h.length >= 2 && cross(h[h.length - 2] as Vec2, h[h.length - 1] as Vec2, q) <= 0)
        h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half([...p].reverse())];
}

const polyOf = (pts: readonly Vec2[]): string =>
  `M${pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;

/** `id` is the asset id the andon tower and HMI are bound to; `packer` is the packing robot's. */
export function inspectionSvg(K: Kit, id: string, packer: string): string {
  const { k, G, P, at, S, L, slab, cyl, hmi, andon, screws, conveyor, faceRule } = K;
  const c = conveyor(84, 100, 4, 24, 20);
  const out = [
    c.back,
    c.belt,
    `<g data-belt="test" data-x0="85" data-x1="182" data-y0="4" data-y1="28" data-z="${c.top}"><path class="iso-line" data-tone="faint" data-cleats="" d=""/><g data-parts-back=""></g></g>`,
  ];
  const FP = G.frameAlong([162, -14, 26.4], [0, 1, 0]);
  out.push(slab({ x: 158, y: -16, w: 8, d: 4, r: 0.6 }, 0, 24, { tone: "mid" }, 2, 0.3));
  out.push(
    S(
      G.solidOf(
        [
          [0, 2.6],
          [10, 2.6],
        ],
        FP,
        P,
      ),
      {
        tone: "mid",
        inner: L(G.arcOf(FP, 2, 2.6, P) + G.arcOf(FP, 8, 2.6, P), { tone: "faint" }),
      },
    ),
  );
  out.push(
    `<g data-rod="pusher"></g><g data-move="pusher">${slab({ x: 156, y: -3.4, w: 12, d: 1.6, r: 0.4 }, 23.6, 6, { tone: "mid" }, 2, 0.2)}</g>`,
  );
  out.push(slab({ x: 126, y: -4, w: 6, d: 4, r: 0.8 }, 0, 54, { tone: "mid" }, 2, 0.3));
  out.push(slab({ x: 124, y: -5, w: 10, d: 39, r: 1.5 }, 54, 6, { tone: "mid" }, 3, 0.5));
  out.push(
    screws(
      [
        [126, -3],
        [132, -3],
        [126, 32],
        [132, 32],
      ],
      60,
    ),
  );
  out.push(andon(id, 129, -1, 60));
  out.push(
    cyl(
      129,
      16,
      4,
      42,
      12,
      { tone: "mid", inner: L(k.sideArc(129, 16, 4, 48, P, 24), { tone: "faint" }) },
      24,
    ),
  );
  out.push(cyl(129, 16, 5.6, 40.4, 1.6, { tone: "mid" }, 28));
  out.push(
    `<g class="sf-eye" data-eye="test">${cyl(129, 16, 2.6, 38, 2.4, { tone: "hi", lit: true }, 20)}</g>`,
  );
  out.push(
    `<path class="sf-flash" data-flash="" d="${k.pathOf(
      k.circleRing(129, 16, 9, 40).map(([x, y]) => at([x, y, 21.2])),
      true,
    )}"/>`,
  );
  out.push(`<g data-parts-front="test"></g>`);
  out.push(slab({ x: 180.4, y: 4.2, w: 1, d: 23.6, r: 0.3 }, 21.6, 4, { tone: "mid" }, 2, 0));
  out.push(c.front);
  const eye = at([183.4, 31, 27]);
  const stopBar =
    slab({ x: 180, y: 1, w: 2, d: 30, r: 0.4 }, 24, 1.4, { tone: "mid" }, 2, 0.2) +
    cyl(183.4, 30, 0.9, 25.4, 2.6, { tone: "mid", crease: "none" }, 12) +
    `<circle class="sf-gled" data-pack-eye="" cx="${eye[0].toFixed(2)}" cy="${eye[1].toFixed(2)}" r="0.45"/>`;
  out.push(stopBar);
  out.push(slab({ x: 126, y: 30, w: 6, d: 4, r: 0.8 }, 0, 54, { tone: "mid" }, 2, 0.3));
  out.push(slab({ x: 134, y: 31, w: 26, d: 4, r: 1 }, 28, 18, { tone: "mid" }, 2, 0.4));
  out.push(hmi(id, 35, 135.2, 158.8, 29.4, 45.4));
  out.push(estop(K, 155, 33, 46));
  const bin = { x: 160, y: 35, w: 16, d: 11, r: 1.2 };
  out.push(slab(bin, 0, 11, { tone: "mid" }, 3, 0.3));
  const binOpening = k.pathOf(
    k.roundedPlan(k.insetPlan(bin, 1.2), 3).map(([x, y]) => at([x, y, 11])),
    true,
  );
  out.push(`<path class="sf-void" d="${binOpening}"/>`);
  out.push(
    `<clipPath id="bin-open"><path d="${binOpening}"/></clipPath><g clip-path="url(#bin-open)" data-scrap=""></g>`,
  );
  out.push(L(k.planOutline(k.insetPlan(bin, 1.2), 11, P, 3), { tone: "lo" }));
  out.push(faceRule(bin.y + bin.d, bin.x + 2, 3, 12, 4.4));
  const tote = (tx: number) => ({ x: tx, y: 0, w: TOTE_W, d: TOTE_D, r: 1.6 });
  const toteSolid = (tx: number): string =>
    S(k.slabOf(tote(tx), 0, 16, P, 3, 0.4), {
      tone: "mid",
      inner: L(k.sideSeam(tote(tx), 12, P, 3), { tone: "faint" }),
    });
  const openingOf = (tx: number): string =>
    k.pathOf(
      k.roundedPlan(k.insetPlan(tote(tx), 1.6), 3).map(([x, y]) => at([x, y, 16])),
      true,
    );
  const rimOf = (tx: number): string =>
    L(k.planOutline(k.insetPlan(tote(tx), 1.6), 16, P, 3), { tone: "lo" }) +
    faceRule(TOTE_D, tx + 3, 4, 14, 5);
  const toteAt = (tx: number, clipId: string, attr: string): string =>
    `<g ${attr}>${toteSolid(tx)}<path class="sf-void" d="${openingOf(tx)}"/><clipPath id="${clipId}"><path d="${openingOf(tx)}"/></clipPath><g clip-path="url(#${clipId})" data-tote-parts=""></g>${rimOf(tx)}</g>`;
  out.push(toteAt(188, "tote-open", 'data-tote=""'));
  const table = { x: 214, y: -1, w: 28, d: 37, r: 1 };
  out.push(
    slab({ x: 239, y: 0, w: 2.4, d: 2.4, r: 0.4 }, -14, 12.4, { tone: "lo" }, 2, 0),
    slab({ x: 239, y: 33.6, w: 2.4, d: 2.4, r: 0.4 }, -14, 12.4, { tone: "lo" }, 2, 0),
  );
  out.push(
    S(k.slabOf(table, -1.6, 1.6, P, 2, 0.3), {
      tone: "mid",
      inner: L(
        [0, 1, 2, 3, 4, 5, 6]
          .map((i) =>
            k.lineOnTop(
              [table.x + 2 + i * 3.9, table.y + 0.3],
              [table.x + 2 + i * 3.9, table.y + table.d - 0.3],
              0,
              P,
            ),
          )
          .join(""),
        { tone: "lo" },
      ),
    }),
  );
  out.push(toteAt(188, "tote-open-full", 'data-tote-full=""'));
  out.push(`<g data-robot="2" data-asset="${packer}" class="sf-robot"></g>`);
  const oc = (
    [
      [188 + 1.6, 1.6],
      [188 + TOTE_W - 1.6, 1.6],
      [188 + TOTE_W - 1.6, TOTE_D - 1.6],
      [188 + 1.6, TOTE_D - 1.6],
    ] as const
  ).map(([x, y]) => at([x, y, 16]));
  const lft = oc.reduce((p, q) => (q[0] < p[0] ? q : p));
  const rgt = oc.reduce((p, q) => (q[0] > p[0] ? q : p));
  const bot = oc.reduce((p, q) => (q[1] > p[1] ? q : p));
  const near: Vec2[] = [
    [lft[0] - 30, lft[1] - 0.6],
    [lft[0], lft[1] - 0.6],
    [bot[0], bot[1] - 0.6],
    [rgt[0], rgt[1] - 0.6],
    [rgt[0] + 30, rgt[1] - 0.6],
    [rgt[0] + 30, 4000],
    [lft[0] - 30, 4000],
  ];
  out.push(
    `<g data-tote-over=""><clipPath id="tote-over-clip"><path d="${polyOf(near)}"/></clipPath><g clip-path="url(#tote-over-clip)">${toteSolid(188)}${rimOf(188)}</g></g>`,
  );
  const pickHull = hull(
    [166, 186].flatMap((x) => [-2, 34].flatMap((y) => [14, 48].map((z) => at([x, y, z])))),
  );
  out.push(
    `<clipPath id="pick-clip"><path d="${polyOf(pickHull)}"/></clipPath><g clip-path="url(#pick-clip)">${c.front}${stopBar}</g>`,
  );
  return out.join("");
}
