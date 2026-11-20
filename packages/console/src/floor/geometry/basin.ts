/**
 * Open concrete basins and channels of the water plant. They are scenery (no engine asset): the
 * water in them is a fixed surface. The aeration basin carries a `data-bubbles` hook the runtime
 * fills while the blower delivers air.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";

interface BasinSpec {
  /** Unique key (clip path id). */
  readonly key: string;
  readonly plan: Plan;
  readonly h: number;
  readonly wall: number;
  readonly waterZ: number;
  /** Aeration: a diffuser grid on the floor of the basin, fed by an air drop pipe at this x, y. */
  readonly diffusers?: boolean;
  readonly drop?: readonly [number, number];
  /** Dosing: where the chemical line ends, a nozzle over the water (x, y, z of the lip). */
  readonly nozzle?: Vec3;
  /** Vertical baffles across the flow (flash mix, contact). */
  readonly baffles?: number;
  /** Flanged nozzles on the east wall (the face the camera sees): centre on the outer face, x direction, pipe radius. */
  readonly ports?: readonly (readonly [x: number, y: number, z: number, dir: 1, r: number])[];
}

const GRID_Z = 7;

function basinSvg(K: Kit, spec: BasinSpec): string {
  const { k, G, P, S, L, slab, cyl, screws } = K;
  const { plan, h, wall, waterZ, key } = spec;
  const out: string[] = [slab(plan, 0, h, { tone: "mid" }, 6, 1)];
  const bore = k.insetPlan(plan, wall);
  const ringOf = (p: Plan, z: number): string => k.planOutline(p, z, P, 6);
  out.push(`<path class="tk-bore" d="${ringOf(bore, h)}"/>`);
  out.push(L(ringOf(k.insetPlan(plan, wall / 2), h), { tone: "faint" }));
  out.push(`<clipPath id="clip-${key}"><path d="${ringOf(bore, h)}"/></clipPath>`);

  const under: string[] = [];
  const nodes: number[] = [];
  if (spec.diffusers) {
    const x0 = bore.x + 12;
    const x1 = bore.x + bore.w - 12;
    for (let i = 1; i <= 4; i++) {
      const y = bore.y + (bore.d * i) / 5;
      for (let j = 0; j < 5; j++) nodes.push(x0 + ((x1 - x0) * j) / 4, y);
    }
  }
  for (let i = 1; i <= (spec.baffles ?? 0); i++) {
    const x = bore.x + (bore.w * i) / ((spec.baffles ?? 0) + 1);
    under.push(
      L(
        k.segment([x, bore.y + 4, 4], [x, bore.y + bore.d * 0.62, 4], P) +
          k.segment([x, bore.y + 4, waterZ - 1], [x, bore.y + bore.d * 0.62, waterZ - 1], P),
        { tone: "faint" },
      ),
    );
  }
  if (under.length) out.push(`<g clip-path="url(#clip-${key})">${under.join("")}</g>`);
  out.push(
    `<path class="tk-water" clip-path="url(#clip-${key})" d="${ringOf(k.insetPlan(plan, wall - 0.4), waterZ)}"/>`,
  );
  if (spec.drop)
    out.push(L(k.ring(spec.drop[0], spec.drop[1], 3.4, waterZ, P, 18), { tone: "faint" }));
  out.push(L(ringOf(bore, h), { tone: "lo" }));
  if (spec.diffusers) {
    out.push(
      `<g clip-path="url(#clip-${key})" data-bubbles="${[GRID_Z + 1.2, waterZ, ...nodes].map((n) => n.toFixed(1)).join(",")}"></g>`,
    );
  }
  out.push(screws(k.corners(plan, wall / 2), h));
  for (const [x, y, z, dir, r] of spec.ports ?? []) {
    const F = G.frameAlong([x, y, z], [dir, 0, 0]);
    out.push(S(G.disc(0, 1.6, r + 2, F, P), { tone: "mid" }));
  }
  if (spec.nozzle) {
    const [nx, ny, nz] = spec.nozzle;
    out.push(
      cyl(nx, ny, 2.6, nz - 3.4, 3.4, { tone: "mid" }, 14),
      cyl(nx, ny, 1.3, nz - 5.4, 2, { tone: "mid", crease: "none" }, 10),
    );
  }
  return out.join("");
}

function channelSvg(K: Kit, plan: Plan, key: string): string {
  const { k, P, L, slab } = K;
  const h = 12;
  const waterZ = h - 3;
  const out: string[] = [slab(plan, 0, h, { tone: "mid" }, 4, 0.8)];
  const bore = k.insetPlan(plan, 4);
  out.push(`<path class="tk-bore" d="${k.planOutline(bore, h, P, 4)}"/>`);
  out.push(
    `<clipPath id="clip-${key}"><path d="${k.planOutline(bore, h, P, 4)}"/></clipPath>` +
      `<path class="tk-water" clip-path="url(#clip-${key})" d="${k.planOutline(k.insetPlan(plan, 3.6), waterZ, P, 4)}"/>`,
  );
  out.push(L(k.planOutline(bore, h, P, 4), { tone: "lo" }));
  const sx = bore.x + 14;
  const wet: string[] = [];
  const dry: string[] = [];
  for (let y = bore.y + 3; y < bore.y + bore.d - 2; y += 3.4) {
    wet.push(k.segment([sx, y, waterZ], [sx, y, h], P));
    dry.push(k.segment([sx, y, h], [sx, y, h + 6], P));
  }
  out.push(
    `<g clip-path="url(#clip-${key})">${L(wet.join(""), { tone: "mid" })}</g>`,
    L(dry.join(""), { tone: "mid" }),
  );
  out.push(
    slab(
      { x: sx - 1.2, y: plan.y, w: 2.4, d: plan.d, r: 0.4 },
      h + 6,
      2.2,
      { tone: "mid" },
      2,
      0.2,
    ),
  );
  return out.join("");
}

function sumpSvg(K: Kit, plan: Plan, key: string): string {
  const { k, P, L, slab } = K;
  const h = 6;
  const out: string[] = [slab(plan, 0, h, { tone: "mid" }, 3, 0.6)];
  const bore = k.insetPlan(plan, 3);
  out.push(`<path class="tk-bore" d="${k.planOutline(bore, h, P, 3)}"/>`);
  out.push(
    `<clipPath id="clip-${key}"><path d="${k.planOutline(bore, h, P, 3)}"/></clipPath><path class="tk-sludge" clip-path="url(#clip-${key})" d="${k.planOutline(bore, h - 2.4, P, 3)}"/>`,
  );
  const grate: string[] = [];
  for (let i = 1; i < 6; i++)
    grate.push(
      k.lineOnTop(
        [bore.x + (bore.w * i) / 6, bore.y],
        [bore.x + (bore.w * i) / 6, bore.y + bore.d],
        h + 0.4,
        P,
      ),
    );
  out.push(L(grate.join(""), { tone: "mid" }));
  return out.join("");
}

function toteSvg(K: Kit, plan: Plan, outletY: number, outletZ: number): string {
  const { k, P, G, S, L, slab, cyl } = K;
  const top = 27;
  const out: string[] = [
    slab(
      { ...plan, x: plan.x - 1, y: plan.y - 1, w: plan.w + 2, d: plan.d + 2 },
      0,
      3,
      { tone: "lo" },
      2,
      0.4,
    ),
  ];
  const x0 = plan.x + 0.8;
  const y0 = plan.y + 0.8;
  const x1 = plan.x + plan.w - 0.8;
  const y1 = plan.y + plan.d - 0.8;
  const bands = [9, 16];
  const far: string[] = [k.segment([x0, y0, 3], [x0, y0, top], P)];
  const near: string[] = [];
  for (const [x, y] of [
    [x0, y1],
    [x1, y1],
    [x1, y0],
  ] as const)
    near.push(k.segment([x, y, 3], [x, y, top], P));
  for (const z of bands) {
    far.push(k.segment([x0, y0, z], [x1, y0, z], P), k.segment([x0, y0, z], [x0, y1, z], P));
    near.push(k.segment([x0, y1, z], [x1, y1, z], P), k.segment([x1, y0, z], [x1, y1, z], P));
  }
  near.push(k.planOutline(k.insetPlan(plan, 0.8), top, P, 2));
  out.push(L(far.join(""), { tone: "lo" }));
  out.push(slab(k.insetPlan(plan, 2.4), 3, top - 6, { tone: "mid" }, 2, 1.4));
  out.push(L(near.join(""), { tone: "lo" }));
  out.push(
    cyl(plan.x + plan.w * 0.5, plan.y + plan.d * 0.3, 2.4, top - 3, 4.4, { tone: "mid" }, 14),
  );
  const F = G.frameAlong([plan.x + 2.4, outletY, outletZ], [-1, 0, 0]);
  out.push(
    S(G.disc(0, 4.4, 1.5, F, P), { tone: "mid" }),
    S(G.disc(1.6, 3.4, 2.4, F, P), { tone: "mid" }),
    S(G.disc(4.4, 6, 2.8, F, P), { tone: "mid" }),
  );
  return out.join("");
}

function outfallSvg(K: Kit, plan: Plan, r: number): string {
  const { k, P, G, S, L, slab, screws } = K;
  const h = 10;
  const out: string[] = [slab(plan, 0, h, { tone: "mid" }, 3, 0.8)];
  const lid = k.insetPlan(plan, 3);
  out.push(slab(lid, h, 0.8, { tone: "lo" }, 2, 0.3));
  const plate: string[] = [];
  for (let i = 1; i < 5; i++) {
    const y = lid.y + (lid.d * i) / 5;
    plate.push(k.lineOnTop([lid.x + 2, y], [lid.x + lid.w - 2, y], h + 1, P));
  }
  out.push(L(plate.join(""), { tone: "faint" }), screws(k.corners(lid, 2), h + 0.8));
  const F = G.frameAlong([plan.x + plan.w / 2, plan.y + plan.d / 2, h + 0.8], [0, 0, 1]);
  out.push(S(G.disc(0, 1.6, r + 2, F, P), { tone: "mid" }));
  return out.join("");
}

export { basinSvg, channelSvg, outfallSvg, sumpSvg, toteSvg };
