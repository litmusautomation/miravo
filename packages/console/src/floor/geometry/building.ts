/**
 * A district heating customer's building: a block on its own footprint with a window grid on the
 * two faces the camera sees (south and east), a parapet, rooftop plant, and a mark of what it is
 * (a hospital cross, a university portico, residential balconies, an office's glazed bands). Each
 * window is a `data-win` hook the runtime lights from the building's occupancy.
 */
import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

export type BuildingKind = "hospital" | "university" | "residential" | "office";

export interface BuildingSpec {
  readonly kind: BuildingKind;
  readonly plan: Plan;
  readonly floors: number;
}

export const STOREY = 14;
const BAY = 11;

export function buildingSvg(K: Kit, spec: BuildingSpec): string {
  const { k, P, S, L, slab, cyl } = K;
  const { plan, floors, kind } = spec;
  const h = floors * STOREY + 4;
  const out: string[] = [];
  const faint = (d: string) => L(d, { tone: "faint" });
  const seams = Array.from({ length: floors - 1 }, (_, i) =>
    k.sideSeam(plan, 4 + (i + 1) * STOREY, P, 2),
  ).join("");
  out.push(
    S(k.slabOf(plan, 0, h, P, 2, 0.6), {
      tone: kind === "office" ? "lo" : "mid",
      inner: faint(seams),
    }),
  );
  out.push(L(k.planOutline(k.insetPlan(plan, 2), h, P, 2), { tone: "lo" }));
  out.push(
    slab(
      { x: plan.x + plan.w * 0.2, y: plan.y + plan.d * 0.2, w: 18, d: 12, r: 1 },
      h,
      7,
      { tone: "mid" },
      2,
      0.3,
    ),
  );
  out.push(cyl(plan.x + plan.w * 0.7, plan.y + plan.d * 0.35, 4, h, 9, { tone: "mid" }, 20));

  const wins: string[] = [];
  let n = 0;
  const win = (x0: number, z0: number, w: number) =>
    `<path class="bd-win" data-win="${n++}" d="M${x0.toFixed(1)} ${(-(z0 + 8)).toFixed(1)}H${(x0 + w).toFixed(1)}V${(-z0).toFixed(1)}H${x0.toFixed(1)}Z"/>`;
  const glaze = kind === "office";
  for (const [len, face, base] of [
    [plan.w, K.front(plan.y + plan.d), plan.x],
    [plan.d, k.sideMatrix([plan.x + plan.w, plan.y + plan.d], 0, P, "right"), 0],
  ] as const) {
    const bays = Math.max(1, Math.floor((len - 6) / BAY));
    const pad = base + (len - bays * BAY) / 2;
    const row: string[] = [];
    for (let f = 0; f < floors; f++) {
      const z0 = 7 + f * STOREY;
      if (glaze) row.push(win(pad + 1, z0, bays * BAY - 2));
      else for (let b = 0; b < bays; b++) row.push(win(pad + b * BAY + 2, z0, BAY - 4));
    }
    wins.push(`<g transform="${face}">${row.join("")}</g>`);
  }
  out.push(...wins);

  const cx = plan.x + plan.w / 2;
  const fy = plan.y + plan.d;
  const canopy = (
    w: number,
    d: number,
    z: number,
    tone: "mid" | "hi",
    post: number,
    dx = 0,
  ): void => {
    const cx = plan.x + plan.w / 2 + dx;
    out.push(
      slab({ x: cx - 4.5, y: fy, w: 9, d: 0.6, r: 0.2 }, 0, z - 1, { tone: "lo" }, 2, 0),
      ...[-1, 1].flatMap((side) => [
        cyl(cx + (side * (w - 3)) / 2, fy + d - 1.2, 1.7, 0, 0.8, { tone: "lo" }, 14),
        cyl(cx + (side * (w - 3)) / 2, fy + d - 1.2, post, 0.8, z - 0.8, { tone: "mid" }, 12),
      ]),
      slab({ x: cx - w / 2, y: fy, w, d, r: 0.5 }, z, 1.4, { tone }, 2, 0.2),
    );
  };
  if (kind === "hospital") {
    out.push(
      slab({ x: cx - 6, y: fy - 1, w: 12, d: 1.2, r: 0.4 }, h - 14, 12, { tone: "lo" }, 2, 0),
    );
    out.push(
      `<g transform="${K.front(fy + 0.25)}"><path class="bd-cross" d="M${cx - 1.4} ${-(h - 3.6)}H${cx + 1.4}V${-(h - 6.6)}H${cx + 4.4}V${-(h - 9.4)}H${cx + 1.4}V${-(h - 12.4)}H${cx - 1.4}V${-(h - 9.4)}H${cx - 4.4}V${-(h - 6.6)}H${cx - 1.4}Z"/></g>`,
    );
    canopy(24, 8, 12, "mid", 0.9);
  } else if (kind === "university") {
    canopy(30, 9, 18, "mid", 1.8, -16);
  } else if (kind === "residential") {
    for (let f = 1; f < floors; f++)
      out.push(
        slab(
          { x: plan.x + 4, y: fy, w: plan.w - 8, d: 4, r: 0.4 },
          4 + f * STOREY,
          1,
          { tone: "mid" },
          2,
          0,
        ),
      );
  } else {
    canopy(20, 7, 14, "mid", 0.9);
  }
  return out.join("");
}
