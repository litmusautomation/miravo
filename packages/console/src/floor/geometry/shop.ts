import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

const Z = -14;

export function mccSvg(K: Kit): string {
  const { k, P, at, S, slab, front, faceRule, screws } = K;
  const out: string[] = [];
  const plinth = { x: -322, y: -262, w: 96, d: 26, r: 1 };
  out.push(`<path class="iso-halo sf-contact" d="${k.haloOf(plinth, Z, 1, P)}"/>`);
  out.push(slab(plinth, Z, 4, { tone: "lo" }, 2, 0.3));
  const fy = plinth.y + plinth.d - 1;
  [0, 1, 2].forEach((i) => {
    const x = plinth.x + 1 + i * 31.4;
    const cab = { x, y: plinth.y + 1, w: 31, d: plinth.d - 2, r: 0.8 };
    const top = Z + 4 + 54;
    const vents: string[] = [];
    for (let z = Z + 10; z < Z + 20; z += 2.2) vents.push(`M${x + 5} ${-z}H${x + 26}`);
    vents.push(`M${x + 5} ${-(Z + 8.8)}H${x + 26}V${-(Z + 20)}H${x + 5}Z`);
    const door = `<g transform="${front(fy)}"><path class="iso-line" data-tone="lo" d="M${x + 2} ${-(top - 2)}H${x + 29}V${-(Z + 6)}H${x + 2}Z"/><path class="iso-line" data-tone="faint" d="${vents.join("")}"/></g>`;
    out.push(S(k.slabOf(cab, Z + 4, 54, P, 2, 0.6), { tone: "mid", inner: door }));
    out.push(
      slab({ x: x + 25.4, y: fy, w: 1.6, d: 1.2, r: 0.4 }, Z + 30, 8, { tone: "mid" }, 2, 0),
    );
    const pilot = at([x + 7, fy, top - 7]);
    const pilotOff = at([x + 10.5, fy, top - 7]);
    out.push(
      `<circle class="sf-pilot" data-pilot="${i}" cx="${pilot[0].toFixed(1)}" cy="${pilot[1].toFixed(1)}" r="0.9"/>`,
    );
    out.push(
      `<circle class="sf-pilot sf-pilot-off" cx="${pilotOff[0].toFixed(1)}" cy="${pilotOff[1].toFixed(1)}" r="0.9"/>`,
    );
    out.push(faceRule(fy, x + 15, top - 10, 11, 5));
    out.push(
      screws(
        [
          [x + 3, cab.y + 3],
          [x + 28, cab.y + 3],
        ],
        top,
      ),
    );
  });
  const tray = { x: plinth.x + 70, y: plinth.y + 4, w: 14, d: 8, r: 0.4 };
  out.push(slab(tray, Z + 58, 4, { tone: "lo" }, 2, 0));
  return out.join("");
}

export function firePointSvg(K: Kit, x: number, y: number): string {
  const { k, P, L, slab, cyl, front } = K;
  const out: string[] = [];
  out.push(
    `<path class="iso-halo sf-contact" d="${k.haloOf({ x: x - 5, y: y - 5, w: 10, d: 10, r: 5 }, Z, 1, P)}"/>`,
  );
  out.push(slab({ x: x - 4, y: y - 8, w: 8, d: 2, r: 0.4 }, Z, 40, { tone: "mid" }, 2, 0.2));
  out.push(
    `<g transform="${front(y - 6)}"><path class="sf-sign" d="M${x - 3.4} ${-(Z + 38)}H${x + 3.4}V${-(Z + 30)}H${x - 3.4}Z"/><path class="sf-sign-mark" d="M${x - 1.2} ${-(Z + 31.6)}H${x + 1.2}V${-(Z + 36.4)}H${x - 1.2}Z"/></g>`,
  );
  out.push(
    `<g class="sf-red">${cyl(
      x,
      y - 2.6,
      2.6,
      Z + 6,
      13,
      { tone: "mid", inner: L(k.sideArc(x, y - 2.6, 2.6, Z + 15, P, 20), { tone: "faint" }) },
      24,
    )}${cyl(x, y - 2.6, 1.2, Z + 19, 2, { tone: "mid" }, 14)}</g>`,
  );
  out.push(
    slab({ x: x - 1.6, y: y - 3.6, w: 3.2, d: 2, r: 0.4 }, Z + 21, 1.2, { tone: "mid" }, 2, 0),
  );
  out.push(
    slab({ x: x - 3.4, y: y - 6.2, w: 6.8, d: 1.2, r: 0.3 }, Z + 4.4, 1.4, { tone: "lo" }, 2, 0),
  );
  return out.join("");
}

export function drainsSvg(K: Kit): string {
  const { k, P, at, L } = K;
  return [
    [-120, -126],
    [120, -126],
  ]
    .map(([x, y]) => {
      const plan = { x: x - 10, y: y - 3, w: 20, d: 6, r: 1 };
      const slots: string[] = [];
      for (let i = 1; i < 10; i++)
        slots.push(k.lineOnTop([plan.x + i * 2, plan.y + 1], [plan.x + i * 2, plan.y + 5], Z, P));
      return (
        `<path class="sf-void" d="${k.pathOf(
          k.roundedPlan(plan, 2).map(([a, b]) => at([a, b, Z])),
          true,
        )}"/>` +
        L(k.planOutline(plan, Z, P, 2), { tone: "mid" }) +
        L(slots.join(""), { tone: "lo" })
      );
    })
    .join("");
}

export function robotZoneSvg(K: Kit, x: number, y: number): string {
  const { k, P, at, L } = K;
  const r0 = 17.6;
  const r1 = 19.6;
  const ring = (r: number): string =>
    k.pathOf(
      k.circleRing(x, y, r, 56).map(([a, b]) => at([a, b, 0])),
      true,
    );
  const hatch: string[] = [];
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    hatch.push(
      k.lineOnTop(
        [x + Math.cos(a) * r0, y + Math.sin(a) * r0],
        [x + Math.cos(a + 0.12) * r1, y + Math.sin(a + 0.12) * r1],
        0,
        P,
      ),
    );
  }
  return (
    `<path class="sf-hatch-edge" d="${ring(r0) + ring(r1)}" fill="none"/>` +
    L(hatch.join(""), { className: "sf-hatch" })
  );
}

export function palletSvg(K: Kit, x: number, y: number): string {
  const { k, P, at, S, L, slab, workpiece } = K;
  const out: string[] = [];
  const deck = { x, y, w: 54, d: 37, r: 0.6 };
  out.push(`<path class="iso-halo sf-contact" d="${k.haloOf(deck, Z, 1, P)}"/>`);
  for (const by of [y + 1, y + 17, y + 33])
    for (const bx of [x + 1, x + 25, x + 49])
      out.push(slab({ x: bx, y: by, w: 4, d: 3, r: 0.3 }, Z, 2.4, { tone: "lo" }, 2, 0));
  const boards: string[] = [];
  for (let i = 1; i < 9; i++)
    boards.push(k.lineOnTop([x + i * 6, y + 0.6], [x + i * 6, y + 36.4], Z + 4, P));
  out.push(
    S(k.slabOf(deck, Z + 2.4, 1.6, P, 2, 0.2), {
      tone: "lo",
      inner: L(boards.join(""), { tone: "faint" }),
    }),
  );
  let n = 0;
  for (const lz of [0, 1])
    for (const tx of [x + 0.5, x + 27.5]) {
      const plan: Plan = { x: tx, y: y + 1, w: 26, d: 35, r: 1.6 };
      const z = Z + 4 + lz * 16;
      out.push(
        S(k.slabOf(plan, z, 16, P, 3, 0.4), {
          tone: "mid",
          inner: L(k.sideSeam(plan, z + 12, P, 3), { tone: "faint" }),
        }),
      );
      if (!lz) continue;
      const opening = k.pathOf(
        k.roundedPlan(k.insetPlan(plan, 1.6), 3).map(([a, b]) => at([a, b, z + 16])),
        true,
      );
      const cells: [number, number][] = [];
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) cells.push([tx + 1.6 + c * 7.9, y + 2.6 + r * 10.9]);
      cells.sort((a, b) => k.depthOf([a[0], a[1], 0], P) - k.depthOf([b[0], b[1], 0], P));
      out.push(
        `<path class="sf-void" d="${opening}"/><clipPath id="pallet-tote-${n}"><path d="${opening}"/></clipPath><g clip-path="url(#pallet-tote-${n++})">${cells.map(([cx, cy]) => workpiece({ x: cx, y: cy, w: 7, d: 10, r: 0.8 }, z + 1 + 3 * 3.6, 3.6)).join("")}</g>`,
      );
      out.push(L(k.planOutline(k.insetPlan(plan, 1.6), z + 16, P, 3), { tone: "lo" }));
    }
  return out.join("");
}

export function jackSvg(K: Kit, x: number, y: number): string {
  const { G, P, S, slab, cyl } = K;
  const out: string[] = [];
  out.push(slab({ x, y: y - 4, w: 6, d: 8, r: 1 }, Z, 4, { tone: "mid" }, 2, 0.3));
  out.push(cyl(x + 3, y, 2.2, Z + 4, 5, { tone: "mid" }, 18));
  const F = G.frameAlong([x + 3, y, Z + 8.6], [0.48, 0, 0.88]);
  out.push(
    S(
      G.solidOf(
        [
          [0, 0.7],
          [22, 0.7],
        ],
        F,
        P,
      ),
      { tone: "mid", crease: "none" },
    ),
  );
  const grip = G.frameAlong([x + 3 + 0.48 * 22, y - 3.2, Z + 8.6 + 0.88 * 22], [0, 1, 0]);
  out.push(
    S(
      G.solidOf(
        [
          [0, 0.8],
          [6.4, 0.8],
        ],
        grip,
        P,
      ),
      { tone: "mid", crease: "none" },
    ),
  );
  return `<g class="sf-yellow">${out.join("")}</g>`;
}

export function bollardSvg(K: Kit, x: number, y: number): string {
  const { k, P, L, cyl } = K;
  return `<path class="iso-halo sf-contact" d="${k.haloOf({ x: x - 3, y: y - 3, w: 6, d: 6, r: 3 }, Z, 1, P)}"/><g class="sf-yellow">${cyl(x, y, 3.2, Z, 1, { tone: "mid" }, 20)}${cyl(
    x,
    y,
    2.2,
    Z + 1,
    20,
    {
      tone: "mid",
      inner: L(k.sideArc(x, y, 2.2, Z + 12, P, 20) + k.sideArc(x, y, 2.2, Z + 15, P, 20), {
        tone: "faint",
      }),
    },
    22,
  )}</g>${cyl(x, y, 2.3, Z + 21, 1.4, { tone: "mid" }, 22)}`;
}
