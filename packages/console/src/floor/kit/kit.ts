import * as k from "./iso";
import * as G from "./lathe";
import type {
  DotStyle,
  LineStyle,
  Plan,
  Projection,
  SolidPaths,
  SolidStyle,
  Vec2,
  Vec3,
} from "./types";

export interface Conveyor {
  readonly back: string;
  readonly belt: string;
  readonly front: string;
  readonly top: number;
}

export interface Kit {
  readonly k: typeof k;
  readonly G: typeof G;
  readonly P: Projection;
  at(p: Vec3): Vec2;
  S(paths: SolidPaths, style?: SolidStyle): string;
  L(d: string, style?: LineStyle): string;
  D(points: ReadonlyArray<readonly number[]>, style?: DotStyle): string;
  slab(
    plan: Plan,
    z: number,
    h: number,
    style?: SolidStyle,
    steps?: number,
    bevel?: number,
  ): string;
  cyl(
    x: number,
    y: number,
    r: number,
    z: number,
    h: number,
    style?: SolidStyle,
    steps?: number,
  ): string;
  byDepth(pts: readonly Vec2[]): Vec2[];
  front(y: number): string;
  screws(pts: readonly Vec2[], z: number): string;
  workpiece(plan: Plan, z: number, h: number): string;
  faceRule(y: number, x0: number, z0: number, w: number, h: number): string;
  hmi(id: string, y: number, x0: number, x1: number, z0: number, z1: number): string;
  andon(id: string, x: number, y: number, z: number): string;
  plinth(plan: Plan, h?: number): string;
  buffer(name: string, x0: number, y0: number, cap: number, cols?: number): string;
  conveyor(x0: number, w: number, y0: number, d: number, z?: number): Conveyor;
  dial(id: string, x: number, y: number, z: number, r?: number): string;
}

export function kitFor(P: Projection): Kit {
  const at = (p: Vec3): Vec2 => k.iso(p, P);
  const S = (paths: SolidPaths, style?: SolidStyle): string => k.solidSvg(paths, style);
  const L = (d: string, style?: LineStyle): string => k.lineSvg(d, style);
  const D = (points: ReadonlyArray<readonly number[]>, style?: DotStyle): string =>
    k.dotsSvg(points, style);
  const slab = (
    plan: Plan,
    z: number,
    h: number,
    style: SolidStyle = { tone: "mid" },
    steps = 3,
    bevel = 0.5,
  ): string => S(k.slabOf(plan, z, h, P, steps, bevel), style);
  const cyl = (
    x: number,
    y: number,
    r: number,
    z: number,
    h: number,
    style: SolidStyle = { tone: "mid" },
    steps = 28,
  ): string => S(k.cylinder(x, y, r, z, h, P, steps), style);
  const byDepth = (pts: readonly Vec2[]): Vec2[] =>
    [...pts].sort((a, b) => k.depthOf([a[0], a[1], 0], P) - k.depthOf([b[0], b[1], 0], P));
  const front = (y: number): string => k.sideMatrix([0, y], 0, P, "left");
  const screws = (pts: readonly Vec2[], z: number): string =>
    D(
      pts.map(([x, y]) => at([x, y, z])),
      { size: 0.45 },
    );
  const rr = (x0: number, z0: number, x1: number, z1: number, r: number): string =>
    k.pathOf(
      k.roundedPlan({ x: x0, y: z0, w: x1 - x0, d: z1 - z0, r }, 4).map(([u, z]): Vec2 => [u, -z]),
      true,
    );

  function workpiece(plan: Plan, z: number, h: number): string {
    const cx = plan.x + plan.w / 2;
    const cy = plan.y + plan.d / 2;
    const r = Math.min(plan.w, plan.d) * 0.2;
    return (
      S(k.slabOf(plan, z, h, P, 2, 0.3), { tone: "hi", lit: true }) +
      `<path class="sf-bore" d="${k.pathOf(
        k.circleRing(cx, cy, r, 20).map(([a, b]) => at([a, b, z + h])),
        true,
      )}"/>`
    );
  }

  function hmi(id: string, y: number, x0: number, x1: number, z0: number, z1: number): string {
    const shape = rr(x0, z0, x1, z1, 1.2);
    const head = `<path class="sf-hmi-head" d="M${x0} ${-z1}H${x1}V${-(z1 - 2.6)}H${x0}Z"/><path class="sf-hmi-tick" d="M${x0 + 1.6} ${-(z1 - 1.3)}H${x0 + Math.min(10, (x1 - x0) * 0.4)}"/>`;
    const grid = [0.33, 0.66]
      .map(
        (f) =>
          `<path class="sf-hmi-grid" d="M${x0 + 1.4} ${-(z0 + 3.4 + (z1 - z0 - 6.6) * f)}H${x1 - 1.4}"/>`,
      )
      .join("");
    const spark = `<path class="sf-spark-fill" data-spark-fill="${id}" d=""/><path class="sf-spark" data-spark="${id}" data-box="${x0 + 1.4},${x1 - 1.4},${z0 + 3.4},${z1 - 3.4}" d=""/>`;
    const bar = `<path class="sf-bar-track" d="M${x0 + 1.4} ${-(z0 + 2.2)}H${x1 - 1.4}V${-(z0 + 1.2)}H${x0 + 1.4}Z"/><path class="sf-bar" data-bar="${id}" data-x="${x0 + 1.4},${x1 - 1.4},${z0 + 1.2},${z0 + 2.2}" d=""/>`;
    const dot = `<circle class="sf-hmi-dot" data-state-dot="${id}" cx="${x1 - 1.6}" cy="${-(z1 - 1.3)}" r="0.75"/>`;
    return `<g transform="${front(y)}"><clipPath id="clip-${id}"><path d="${shape}"/></clipPath><path class="sf-hmi" d="${shape}"/><g clip-path="url(#clip-${id})">${head}${grid}${spark}${bar}${dot}</g><path class="iso-line" data-tone="lo" d="${shape}"/></g>`;
  }

  function andon(id: string, x: number, y: number, z: number): string {
    const glow = `<path class="sf-glow" data-glow="${id}" d="${k.pathOf(
      k.circleRing(x, y, 9, 40).map(([a, b]) => at([a, b, z])),
      true,
    )}"/>`;
    const out = [
      glow,
      cyl(x, y, 2.6, z, 1.4, { tone: "mid" }, 20),
      cyl(x, y, 1, z + 1.4, 3, { tone: "mid", crease: "none" }, 14),
    ];
    ["g", "a", "r"].reverse().forEach((c, i) => {
      out.push(
        `<g class="sf-lamp" data-andon="${id}" data-c="${c}">${cyl(x, y, 2.4, z + 4.4 + i * 3.6, 3.6, { tone: "mid" }, 20)}</g>`,
      );
    });
    out.push(cyl(x, y, 2.6, z + 15.2, 1, { tone: "mid" }, 20));
    return out.join("");
  }

  function plinth(plan: Plan, h = 10): string {
    const out = [`<path class="iso-halo" d="${k.haloOf(plan, -h - 4, h, P)}"/>`];
    for (const [x, y] of byDepth(k.corners(plan, 18))) {
      out.push(
        cyl(x, y, 6, -h - 4, 1.4, { tone: "lo" }),
        cyl(x, y, 4.6, -h - 2.6, 2.6, { tone: "mid" }),
      );
    }
    out.push(S(k.slabOf(plan, -h, h, P, 8, 1.4), { tone: "mid" }));
    out.push(L(k.planOutline(k.insetPlan(plan, 5), 0, P, 8), { tone: "lo" }));
    const sc = k.corners(plan, 10);
    out.push(
      L(sc.map(([x, y]) => k.ring(x, y, 2, 0, P, 16)).join(""), { tone: "lo" }),
      screws(sc, 0),
    );
    return out.join("");
  }

  function buffer(name: string, x0: number, y0: number, cap: number, cols = 5): string {
    const cw = 7;
    const cd = 12;
    const rows = Math.ceil(cap / cols);
    const plan: Plan = { x: x0, y: y0, w: cols * cw + 4, d: rows * cd + 4, r: 1.5 };
    const out = [slab(plan, 0, 5, { tone: "mid" }, 3, 0.4)];
    const cells: { i: number; plan: Plan }[] = [];
    for (let i = 0; i < cap; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      cells.push({
        i,
        plan: {
          x: x0 + 2 + c * cw + 0.6,
          y: y0 + 2 + r * cd + 0.6,
          w: cw - 1.2,
          d: cd - 1.2,
          r: 0.6,
        },
      });
    }
    out.push(L(cells.map((c) => k.planOutline(c.plan, 5, P, 2)).join(""), { tone: "faint" }));
    const sorted = [...cells].sort(
      (a, b) => k.depthOf([a.plan.x, a.plan.y, 0], P) - k.depthOf([b.plan.x, b.plan.y, 0], P),
    );
    for (const c of sorted) {
      out.push(
        `<g class="sf-part" data-slot="${name}:${c.i}">${workpiece(k.insetPlan(c.plan, 0.8), 5, 4)}</g>`,
      );
    }
    out.push(
      screws(
        [
          [plan.x + 1.4, plan.y + 1.4],
          [plan.x + plan.w - 1.4, plan.y + 1.4],
        ],
        5,
      ),
    );
    return out.join("");
  }

  function conveyor(x0: number, w: number, y0: number, d: number, z = 20): Conveyor {
    const back: string[] = [];
    const frontParts: string[] = [];
    const railB: Plan = { x: x0, y: y0 - 3, w, d: 3, r: 0.8 };
    const railF: Plan = { x: x0, y: y0 + d, w, d: 3, r: 0.8 };
    for (const lx of [x0 + 5, x0 + w - 8])
      back.push(slab({ x: lx, y: y0 - 2.5, w: 3, d: 3, r: 0.6 }, 0, z, { tone: "mid" }, 2, 0));
    back.push(
      slab({ x: x0 + 5, y: y0 - 2.5, w: w - 10, d: 2, r: 0.4 }, 4, 2, { tone: "lo" }, 2, 0),
    );
    back.push(slab(railB, z - 2, 6, { tone: "mid" }, 2, 0.3));
    const drum = (x: number): string =>
      S(G.disc(0, d, 1.5, G.frameAlong([x, y0, z - 0.5], [0, 1, 0]), P), { tone: "mid" });
    back.push(drum(x0 + 2.5));
    const belt =
      slab(
        { x: x0 + 1, y: y0, w: w - 2, d, r: 1 },
        z - 2,
        3,
        { tone: "lo", crease: "faint" },
        3,
        0,
      ) + drum(x0 + w - 2.5);
    frontParts.push(slab(railF, z - 2, 6, { tone: "mid" }, 2, 0.3));
    for (const lx of [x0 + 5, x0 + w - 8])
      frontParts.push(
        slab({ x: lx, y: y0 + d + 0.5, w: 3, d: 3, r: 0.6 }, 0, z - 2, { tone: "mid" }, 2, 0),
      );
    frontParts.push(
      slab({ x: x0 + 5, y: y0 + d + 1, w: w - 10, d: 2, r: 0.4 }, 4, 2, { tone: "lo" }, 2, 0),
    );
    frontParts.push(
      screws(
        [
          [x0 + 4, y0 + d + 1.5],
          [x0 + w / 2, y0 + d + 1.5],
          [x0 + w - 4, y0 + d + 1.5],
        ],
        z + 4,
      ),
    );
    const ends: string[] = [];
    for (let x = x0 + 6; x <= x0 + w - 6; x += 6)
      ends.push(k.sideRing([x, y0 + d + 3, z + 1], 0.7, "y", P));
    frontParts.push(L(ends.join(""), { tone: "lo" }));
    return { back: back.join(""), belt, front: frontParts.join(""), top: z + 1 };
  }

  function dial(id: string, x: number, y: number, z: number, r = 8): string {
    const top = z + 4;
    const t = k.radialTicks(
      x,
      y,
      r * 0.78,
      r > 5 ? 40 : 16,
      r > 5 ? 5 : 4,
      top,
      [r * 0.12, r * 0.27],
      P,
      -Math.PI * 0.75,
      Math.PI * 1.5,
    );
    return [
      cyl(x, y, r, z, 4, { tone: "mid", crease: "lo" }, 48),
      `<path class="sf-dial-face" d="${k.pathOf(
        k.circleRing(x, y, r * 0.86, 48).map(([a, b]) => k.iso([a, b, top], P)),
        true,
      )}"/>`,
      L(k.ring(x, y, r * 0.82, top, P, 48), { tone: "lo" }),
      L(t.minor, { tone: "lo" }),
      L(t.major, { tone: "mid" }),
      L(k.ring(x, y, 1, top, P, 12), { tone: "mid" }),
      `<path class="iso-line sf-needle" data-tone="lit" data-free="start" data-needle="${id}" data-at="${x},${y},${top},${r}" d=""/>`,
    ].join("");
  }

  function faceRule(y: number, x0: number, z0: number, w: number, h: number): string {
    const box = rr(x0, z0, x0 + w, z0 + h, 0.6);
    const rows = [0.62, 0.3]
      .map(
        (f, i) =>
          `<path class="iso-line" data-tone="lo" data-free="" d="M${x0 + 2.4} ${-(z0 + h * f)}H${x0 + w * (i ? 0.55 : 0.8)}"/>`,
      )
      .join("");
    return `<g transform="${front(y)}"><path class="sf-plate" d="${box}"/>${rows}<path class="iso-line" data-tone="lo" d="${box}"/><circle class="sf-screw" cx="${x0 + w - 1.2}" cy="${-(z0 + h / 2)}" r="0.4"/></g>`;
  }

  return {
    k,
    G,
    P,
    at,
    S,
    L,
    D,
    slab,
    cyl,
    byDepth,
    front,
    screws,
    workpiece,
    faceRule,
    hmi,
    andon,
    plinth,
    buffer,
    conveyor,
    dial,
  };
}
