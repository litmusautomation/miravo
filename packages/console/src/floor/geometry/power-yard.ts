import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";

export function trenchSvg(K: Kit, runs: readonly Plan[]): string {
  const { k, P, L, slab } = K;
  const out: string[] = [];
  for (const run of runs) {
    out.push(slab(run, 0, 1.4, { tone: "lo" }, 2, 0.2));
    const joints: string[] = [];
    if (run.w >= run.d)
      for (let x = run.x + 9; x < run.x + run.w - 2; x += 9)
        joints.push(k.lineOnTop([x, run.y + 0.8], [x, run.y + run.d - 0.8], 1.5, P));
    else
      for (let y = run.y + 9; y < run.y + run.d - 2; y += 9)
        joints.push(k.lineOnTop([run.x + 0.8, y], [run.x + run.w - 0.8, y], 1.5, P));
    out.push(
      L(joints.join("") + k.planOutline(k.insetPlan(run, 0.8), 1.5, P, 2), { tone: "faint" }),
    );
  }
  return out.join("");
}

export function backWallSvg(
  K: Kit,
  plan: Plan,
  height: number,
  louvres: readonly number[],
): string {
  const { k, P, S, L, slab } = K;
  const joints: string[] = [];
  const south = plan.y + plan.d;
  for (let x = plan.x + 14; x < plan.x + plan.w - 4; x += 14)
    joints.push(k.segment([x, south, 3], [x, south, height - 5], P));
  const out = [
    S(k.slabOf(plan, 0, height, P, 2, 0.4), {
      tone: "lo",
      inner: L(joints.join("") + k.sideSeam(plan, 4, P, 2), { tone: "faint" }),
    }),
    slab(
      { x: plan.x - 1.5, y: plan.y - 1.5, w: plan.w + 3, d: plan.d + 3, r: 0.4 },
      height,
      2.2,
      { tone: "mid" },
      2,
      0.2,
    ),
  ];
  for (const cx of louvres) {
    const slats: string[] = [];
    for (let z = 22; z <= height - 12; z += 3)
      slats.push(`<path class="iso-line" data-tone="lo" d="M${cx - 20} ${-z}H${cx + 20}"/>`);
    out.push(
      `<g transform="${K.front(south + 0.1)}"><path class="sf-plate" d="M${cx - 21} ${-(height - 9)}H${cx + 21}V${-18}H${cx - 21}Z"/>${slats.join("")}</g>`,
    );
  }
  return out.join("");
}

export function bundSvg(K: Kit, plan: Plan, part: "back" | "front"): string {
  const { k, P, slab, L } = K;
  const t = 3;
  const h = 9;
  const walls: Plan[] =
    part === "back"
      ? [
          { x: plan.x, y: plan.y, w: plan.w, d: t, r: 0.4 },
          { x: plan.x, y: plan.y + t, w: t, d: plan.d - 2 * t, r: 0.4 },
        ]
      : [
          { x: plan.x, y: plan.y + plan.d - t, w: plan.w, d: t, r: 0.4 },
          { x: plan.x + plan.w - t, y: plan.y + t, w: t, d: plan.d - 2 * t, r: 0.4 },
        ];
  const out = walls.map((w) => slab(w, 0, h, { tone: "mid" }, 2, 0.3));
  if (part === "front")
    out.push(
      L(
        k.segment([plan.x + 3, plan.y + plan.d, 4.4], [plan.x + plan.w, plan.y + plan.d, 4.4], P) +
          k.segment([plan.x + plan.w, plan.y + 3, 4.4], [plan.x + plan.w, plan.y + plan.d, 4.4], P),
        { tone: "faint" },
      ),
    );
  return out.join("");
}

export const FILL_VALVE_LENGTH = 14;

export function fillValveSvg(K: Kit, [x, y0, z]: Vec3): string {
  const { G, P, S, cyl, slab, screws } = K;
  const F = G.frameAlong([x, y0, z], [0, 1, 0]);
  const L = FILL_VALVE_LENGTH;
  return [
    S(
      G.solidOf(
        [
          [0, 3.8],
          [1.6, 5.2],
          [2.6, 5.2],
          [3.6, 4.2],
          [L - 3.6, 4.2],
          [L - 2.6, 5.2],
          [L - 1.6, 5.2],
          [L, 3.8],
        ],
        F,
        P,
      ),
      { tone: "mid" },
    ),
    cyl(x, y0 + L / 2, 2.4, z + 3.6, 6, { tone: "mid", crease: "none" }, 14),
    slab(
      { x: x - 4.6, y: y0 + L / 2 - 3.6, w: 9.2, d: 7.2, r: 1 },
      z + 9.6,
      9,
      { tone: "mid" },
      2,
      0.4,
    ),
    cyl(x, y0 + L / 2, 2.6, z + 18.6, 1.8, { tone: "lo" }, 14),
    screws(
      [
        [x - 3.4, y0 + L / 2 + 3.7],
        [x + 3.4, y0 + L / 2 + 3.7],
      ],
      z + 15,
    ),
  ].join("");
}
