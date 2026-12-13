import type { Kit } from "../kit/kit";
import type { Vec2, Vec3 } from "../kit/types";

const chillerDials = (id: string): readonly [string, string] => [
  `${id}:suction`,
  `${id}:discharge`,
];

/**
 * `id` binds the HMI and names the dials. The instance hook is `data-chiller` (where refrigerant
 * hisses out of a leak); the fans are `data-fan` (`x,y,z,r`) and the condenser grime `data-foul`.
 */
export const CHILLER_SIDE_RETURN: Vec3 = [-148.4, -130, 44];

/**
 * Where the return stub sits: beside the supply on the front, on the right side
 * (`CHILLER_SIDE_RETURN`), or not drawn where a floor pipes the supply only.
 */
type ChillerReturn = "front" | "side" | "none";

export function chillerSvg(K: Kit, id: string, ret: ChillerReturn = "front"): string {
  const sideReturn = ret === "side";
  const gauges = chillerDials(id);
  const { k, G, P, at, S, L, D, slab, cyl, hmi, screws, dial, faceRule } = K;
  const box = { x: -248, y: -164, w: 92, d: 58, r: 3 };
  const out = [
    slab(
      { x: box.x + 4, y: box.y + 4, w: box.w - 8, d: box.d - 8, r: 2 },
      0,
      4,
      { tone: "lo" },
      3,
      0,
    ),
  ];
  const louvers: string[] = [];
  for (let z = 8; z <= 30; z += 4.4)
    louvers.push(
      k.pathOf(
        k
          .roundedPlan({ x: box.x + 6, y: z, w: 38, d: 1.6, r: 0.8 }, 3)
          .map(([u, zz]) => at([u, box.y + box.d, zz])),
        true,
      ),
    );
  const fins: string[] = [];
  for (let y = box.y + 5; y <= box.y + box.d - 5; y += 2.2)
    fins.push(k.segment([box.x + box.w, y, 6], [box.x + box.w, y, 26], P));
  const inner =
    L(k.sideSeam(box, 26, P, 4), { tone: "faint" }) +
    L(k.sideSeam(box, 6, P, 4), { tone: "faint" }) +
    L(louvers.join(""), { tone: "lo" }) +
    L(fins.join(""), { tone: "faint" });
  out.push(S(k.slabOf(box, 4, 46, P, 4, 1), { tone: "mid", inner }));
  for (const fx of [box.x + 24, box.x + 68]) {
    out.push(cyl(fx, box.y + 29, 15, 50, 2.4, { tone: "mid" }, 56));
    out.push(L(k.ring(fx, box.y + 29, 13, 52.4, P, 56), { tone: "lo" }));
    out.push(
      `<path class="iso-line" data-tone="mid" data-fan="${fx},${box.y + 29},52.4,13" d=""/>`,
    );
    out.push(
      L([5, 9].map((r) => k.ring(fx, box.y + 29, r, 52.4, P, 32)).join(""), { tone: "faint" }),
    );
    out.push(L(k.ring(fx, box.y + 29, 2.4, 52.4, P, 16), { tone: "mid" }));
    out.push(
      `<path class="sf-grime" data-foul="" style="opacity:0" d="${k.pathOf(
        k.circleRing(fx, box.y + 29, 12.6, 40).map(([x, y]) => at([x, y, 52.6])),
        true,
      )}"/>`,
    );
    out.push(
      screws(
        [0, 1, 2, 3].map(
          (i): Vec2 => [
            fx + Math.cos(i * 1.571 + 0.785) * 14,
            box.y + 29 + Math.sin(i * 1.571 + 0.785) * 14,
          ],
        ),
        52.4,
      ),
    );
  }
  for (const [i, gauge] of gauges.entries())
    out.push(dial(gauge, box.x + (i ? 60 : 50), box.y + box.d - 6, 50, 3.6));
  out.push(hmi(id, box.y + box.d, box.x + 50, box.x + 86, 9, 31));
  out.push(faceRule(box.y + box.d, box.x + 50, 34, 22, 6));
  out.push(screws(k.corners(box, 3), 50));
  out.push(`<path class="iso-line" data-chiller="${box.x + 50},${box.y + 52},54" d=""/>`);
  for (const px of ret === "front" ? [box.x + 12, box.x + 26] : [box.x + 12]) {
    const F = G.frameAlong([px, box.y + box.d, 40], [0, 1, 0]);
    out.push(
      S(G.disc(0, 6, 3, F, P), { tone: "mid" }),
      S(G.disc(6, 7.6, 4.4, F, P), { tone: "mid" }),
    );
    out.push(D(G.dotsOf(F, 7.6, 3.5, 4, P, { all: true, phase: 0.785 }), { size: 0.35 }));
  }
  if (sideReturn) {
    const [, sy, sz] = CHILLER_SIDE_RETURN;
    const F = G.frameAlong([box.x + box.w, sy, sz], [1, 0, 0]);
    out.push(
      S(G.disc(0, 6, 3, F, P), { tone: "mid" }),
      S(G.disc(6, 7.6, 4.4, F, P), { tone: "mid" }),
      D(G.dotsOf(F, 7.6, 3.5, 4, P, { all: true, phase: 0.785 }), { size: 0.35 }),
    );
  }
  return out.join("");
}
