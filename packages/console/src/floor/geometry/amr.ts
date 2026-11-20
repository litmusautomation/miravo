import type { Kit } from "../kit/kit";
import { faceRect } from "./line-parts";

/** `id` is the asset id the alarm halo is bound to. */
export function amrSvg(K: Kit, id: string): string {
  const { k, P, at, S, L, front, faceRule } = K;
  const Z = -14;
  const body = { x: 243, y: -1, w: 28, d: 37, r: 3 };
  const deck = { x: 243.6, y: -0.4, w: 26.8, d: 35.8, r: 1.2 };
  const rollers = Array.from({ length: 7 }, (_, i) =>
    k.lineOnTop(
      [deck.x + 1.8 + i * 3.9, deck.y + 0.4],
      [deck.x + 1.8 + i * 3.9, deck.y + deck.d - 0.4],
      0,
      P,
    ),
  ).join("");
  const tx = 243;
  const plan = { x: tx, y: 0, w: 26, d: 35, r: 1.6 };
  const opening = k.pathOf(
    k.roundedPlan(k.insetPlan(plan, 1.6), 3).map(([x, y]) => at([x, y, 16])),
    true,
  );
  const tote = `<g data-tote-amr="">${S(k.slabOf(plan, 0, 16, P, 3, 0.4), { tone: "mid", inner: L(k.sideSeam(plan, 12, P, 3), { tone: "faint" }) })}<path class="sf-void" d="${opening}"/><clipPath id="tote-open-amr"><path d="${opening}"/></clipPath><g clip-path="url(#tote-open-amr)" data-tote-parts=""></g>${L(k.planOutline(k.insetPlan(plan, 1.6), 16, P, 3), { tone: "lo" })}${faceRule(35, tx + 3, 4, 14, 5)}</g>`;
  return `<g data-amr="" data-asset="${id}"><path class="iso-halo sf-contact" d="${k.haloOf(body, Z, 1, P)}"/><path class="sf-alarm" data-alarm="${id}" d="${k.haloOf(body, Z, 1, P)}"/>${S(k.slabOf(body, Z + 0.8, 10.8, P, 3, 0.6), { tone: "mid", inner: L(k.sideSeam(body, Z + 4, P, 3), { tone: "faint" }) })}${faceRect(K, body.y + body.d, 262, Z + 3, 268, Z + 5.2, "sf-void")}<g transform="${front(body.y + body.d)}"><path class="sf-amr-led" data-amr-led="" d="M246 ${-(-4)}H258V${-(-4.6)}H246Z"/></g>${S(k.slabOf(deck, -2.4, 2.4, P, 2, 0.3), { tone: "lo", inner: L(rollers, { tone: "mid" }) })}${tote}</g>`;
}
