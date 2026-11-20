import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";

const HALF_W = 46;
const HALF_D = 20;
const CURB_H = 4;
const TOP = 32;

export const RTU_SUPPLY: Vec3 = [-32, 0, TOP + 4];
export const RTU_PLAN: Plan = { x: -HALF_W, y: -HALF_D, w: HALF_W * 2, d: HALF_D * 2, r: 2 };

export function rtuSvg(K: Kit, id: string, supply: "top" | "downshot" = "top"): string {
  const { k, G, P, S, L, D, slab, cyl, hmi, screws } = K;
  const out: string[] = [];
  out.push(
    slab(
      { x: -HALF_W + 2, y: -HALF_D + 2, w: HALF_W * 2 - 4, d: HALF_D * 2 - 4, r: 1 },
      0,
      CURB_H,
      { tone: "lo" },
      2,
      0,
    ),
  );
  const box = { x: -HALF_W, y: -HALF_D, w: HALF_W * 2, d: HALF_D * 2, r: 1.5 };
  const fins: string[] = [];
  for (let y = -HALF_D + 3; y <= HALF_D - 3; y += 2)
    fins.push(k.segment([HALF_W, y, CURB_H + 4], [HALF_W, y, TOP - 4], P));
  const split =
    k.segment([4, HALF_D, CURB_H], [4, HALF_D, TOP], P) +
    k.segment([4, HALF_D, TOP], [4, -HALF_D, TOP], P);
  out.push(
    S(k.slabOf(box, CURB_H, TOP - CURB_H, P, 3, 0.6), {
      tone: "mid",
      inner: L(fins.join(""), { tone: "faint" }) + L(split, { tone: "lo" }),
    }),
  );

  const face = K.front(HALF_D);
  out.push(
    slab(
      { x: -HALF_W + 3, y: HALF_D, w: 18, d: 5, r: 0.6 },
      CURB_H + 10,
      16,
      { tone: "mid" },
      2,
      0.3,
    ),
  );
  const louvres = [16, 19.5, 23, 26.5].map((z) => `M${-HALF_W + 5} ${-z}H${-HALF_W + 19}`).join("");
  out.push(
    `<g transform="${K.front(HALF_D + 5)}"><path class="iso-line" data-tone="lo" d="${louvres}"/></g>`,
  );
  out.push(
    `<g transform="${face}"><path class="iso-line" data-tone="lo" fill="none" d="M-24 ${-(CURB_H + 3)}H-6V${-(TOP - 3)}H-24Z"/>` +
      `<path class="sf-grime" data-foul="" style="opacity:0" d="M-23.5 ${-(CURB_H + 3.5)}H-6.5V${-(TOP - 3.5)}H-23.5Z"/>` +
      `<path class="iso-line" data-tone="lo" fill="none" d="M24 ${-(CURB_H + 3)}H42V${-(TOP - 3)}H24Z"/></g>`,
  );
  out.push(
    D(
      [CURB_H + 8, TOP - 8].flatMap((z) => [K.at([-8, HALF_D, z]), K.at([40, HALF_D, z])]),
      { size: 0.4 },
    ),
  );
  out.push(`<path class="iso-line" data-rtu="33,${HALF_D},${TOP - 8}" d=""/>`);
  out.push(hmi(id, HALF_D, 7, 21, CURB_H + 5, TOP - 5));

  if (supply === "top") {
    const F = G.frameAlong([RTU_SUPPLY[0], RTU_SUPPLY[1], TOP], [0, 0, 1]);
    out.push(
      S(G.disc(0, 2.6, 5, F, P), { tone: "mid" }),
      S(G.disc(2.6, 4, 6.2, F, P), { tone: "mid" }),
    );
  }
  for (const fx of [16, 34]) {
    out.push(cyl(fx, 0, 9.5, TOP, 2, { tone: "mid" }, 40));
    out.push(L(k.ring(fx, 0, 8, TOP + 2, P, 40), { tone: "lo" }));
    out.push(`<path class="iso-line" data-tone="mid" data-fan="${fx},0,${TOP + 2},8" d=""/>`);
    out.push(L(k.ring(fx, 0, 1.6, TOP + 2, P, 16), { tone: "mid" }));
  }
  out.push(screws(k.corners(box, 2.5), TOP));
  return out.join("");
}
