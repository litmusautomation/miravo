import { haloOf, insetPlan, planOutline, sideSeam, slabOf } from "../kit/iso";
import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

export function floorSlabSvg(K: Kit, floor: Plan): string {
  const { P, L } = K;
  return [
    `<path class="iso-halo" d="${haloOf(floor, -21, 7, P)}" style="opacity:.7"/>`,
    K.S(slabOf(floor, -21, 7, P, 10, 1.6), {
      tone: "lo",
      inner: L(sideSeam(floor, -17, P, 10), { tone: "faint" }),
    }),
    L(planOutline(insetPlan(floor, 6), -14, P, 10), { tone: "faint" }),
  ].join("");
}
