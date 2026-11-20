import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";

interface Nozzle {
  readonly angle: number;
  readonly z: number;
  readonly r: number;
  readonly role?: "inlet" | "outlet";
  readonly roof?: readonly [x: number, y: number];
}

interface TankSpec {
  readonly r: number;
  readonly h: number;
  readonly open?: boolean;
  readonly nozzles: readonly Nozzle[];
  readonly spout?: Vec3;
  readonly windowX?: number;
  readonly panelX?: number;
}

const NOZZLE_STUB = 7;
const RAD = Math.PI / 180;
const ROOF_TOP = 3.4;

const NOZZLE_FACE = NOZZLE_STUB - 1.7;

function tankPort(spec: TankSpec, n: Nozzle): Vec3 {
  if (n.roof) return [n.roof[0], n.roof[1], spec.h + ROOF_TOP + NOZZLE_FACE];
  const reach = spec.r + NOZZLE_FACE;
  return [Math.cos(n.angle * RAD) * reach, Math.sin(n.angle * RAD) * reach, n.z];
}

function tankPlan(spec: TankSpec): Plan {
  return { x: -spec.r, y: -spec.r, w: spec.r * 2, d: spec.r * 2, r: spec.r };
}

function surfaceRange(spec: TankSpec): readonly [number, number] {
  return [6, spec.h - 3];
}

function tankSvg(K: Kit, id: string, spec: TankSpec): string {
  const { k, G, P, at, S, L, slab, cyl, hmi, screws } = K;
  const { r, h } = spec;
  const out: string[] = [];
  const ring = (rr: number, z: number): string =>
    k.pathOf(
      k.circleRing(0, 0, rr, 72).map(([x, y]) => at([x, y, z])),
      true,
    );

  // A nozzle on the shell's far side (pointing straight away from the camera) draws before the shell,
  // which hides its flange; every other nozzle draws after it.
  const { cosA, sinA } = k.cameraOf(P);
  const nozzleSvgs = (far: boolean): string[] => {
    const parts: string[] = [];
    for (const n of spec.nozzles) {
      if (n.roof) continue;
      const a = n.angle * RAD;
      if (Math.cos(a) * cosA + Math.sin(a) * sinA < -0.7 !== far) continue;
      const F = G.frameAlong(
        [Math.cos(a) * (r - 0.5), Math.sin(a) * (r - 0.5), n.z],
        [Math.cos(a), Math.sin(a), 0],
      );
      parts.push(
        S(G.disc(0, NOZZLE_STUB - 1.6, n.r + 0.5, F, P), { tone: "mid" }),
        S(G.disc(NOZZLE_STUB - 3, NOZZLE_STUB - 1.2, n.r + 2, F, P), { tone: "mid" }),
      );
    }
    return parts;
  };
  out.push(...nozzleSvgs(true));

  out.push(cyl(0, 0, r + 2.4, 0, 1.6, { tone: "lo" }, 64));
  out.push(cyl(0, 0, r, 1.6, h - 1.6, { tone: "mid" }, 72));
  for (const f of [0.34, 0.68]) out.push(L(k.sideArc(0, 0, r, h * f, P, 48), { tone: "faint" }));
  const bolts: [number, number][] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    bolts.push([Math.cos(a) * (r + 1.2), Math.sin(a) * (r + 1.2)]);
  }
  out.push(screws(bolts, 1.6));

  const roofNozzles: string[] = [];
  for (const n of spec.nozzles) {
    if (!n.roof) continue;
    const z0 = h + ROOF_TOP;
    roofNozzles.push(
      cyl(n.roof[0], n.roof[1], n.r + 0.5, z0, NOZZLE_STUB - 1.6, { tone: "mid" }, 16),
      cyl(n.roof[0], n.roof[1], n.r + 2, z0 + NOZZLE_STUB - 3, 1.8, { tone: "mid" }, 20),
    );
  }
  out.push(...nozzleSvgs(false));

  const lamp = (name: string, p: Vec3, rr: number): string => {
    const [x, y] = at(p);
    return `<circle class="sf-gled" data-lamp="${name}" data-s="" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${rr}"/>`;
  };
  if (spec.open) {
    const bore = r - 3.2;
    out.push(L(ring(r - 0.6, h), { tone: "lo" }), `<path class="tk-bore" d="${ring(bore, h)}"/>`);
    const [zMin, zMax] = surfaceRange(spec);
    out.push(
      `<clipPath id="bore-${id}"><path d="${ring(bore, h)}"/></clipPath>` +
        `<path class="tk-water" data-surface="0,0,${bore},${zMin},${zMax}" clip-path="url(#bore-${id})" d=""/>` +
        // the runtime's ripples spread on the surface, so the near wall hides what reaches past the bore
        `<g data-ripples clip-path="url(#bore-${id})"></g>`,
    );
    out.push(L(ring(bore, h), { tone: "lo" }));
    out.push(cyl(0, 0, 5, h - 6, 6, { tone: "mid" }, 20));
    if (spec.spout) {
      const [sx, sy, sz] = spec.spout;
      out.push(
        `<path class="tk-stream" data-inlet="${sx},${sy},${sz}" d=""/>`,
        cyl(sx, sy, 2.2, sz - 0.6, 0.6, { tone: "mid" }, 14),
      );
    }
  } else {
    out.push(
      cyl(0, 0, r - 2, h, 2.2, { tone: "mid" }, 64),
      cyl(0, 0, r * 0.62, h + 2.2, 1.2, { tone: "mid" }, 48),
    );
    out.push(L(ring(r * 0.4, h + 3.4), { tone: "faint" }));
    out.push(
      cyl(r * 0.2, -r * 0.45, 3.6, h + 2.2, 2, { tone: "mid" }, 16),
      cyl(r * 0.2, -r * 0.45, 1.6, h + 4.2, 4, { tone: "mid" }, 12),
    );
    const tx = -r * 0.3;
    const ty = r * 0.12;
    out.push(
      cyl(tx, ty, 2.6, h + 2.2, 5, { tone: "mid" }, 16),
      cyl(tx, ty, 1.4, h + 7.2, 7, { tone: "lo" }, 12),
    );
    out.push(lamp("level", [tx, ty, h + 14.4], 1));
    const bx = r * 0.55;
    const by = r * 0.6;
    out.push(
      cyl(bx, by, 1.2, h + 2.2, 3, { tone: "mid", crease: "none" }, 12),
      cyl(bx, by, 2.2, h + 5.2, 4, { tone: "mid" }, 16),
    );
    out.push(lamp("high", [bx, by, h + 10], 1.2));
    const ta = 52 * RAD;
    const tpx = Math.cos(ta) * r;
    const tpy = Math.sin(ta) * r;
    out.push(
      slab(
        { x: tpx - 2.4, y: tpy - 1, w: 4.8, d: 5, r: 0.8 },
        h * 0.62,
        6,
        { tone: "mid" },
        2,
        0.2,
      ),
    );
    out.push(lamp("temp", [tpx, tpy + 4.2, h * 0.62 + 4.6], 0.9));
    const wx = spec.windowX ?? -16;
    const yf = r + 2;
    const zw0 = 8;
    const zw1 = h - 10;
    out.push(
      slab(
        { x: wx - 6, y: r - 3 - 0.8, w: 12, d: 5.4, r: 1 },
        zw0 - 2,
        zw1 - zw0 + 4,
        { tone: "lo" },
        2,
        0.3,
      ),
    );
    const ticks = [0, 25, 50, 75, 100]
      .map((p) => {
        const z = zw0 + ((zw1 - zw0) * p) / 100;
        return `M${wx + 3.2} ${-z}H${wx + 5.2}`;
      })
      .join("");
    out.push(
      `<g transform="${K.front(yf)}"><path class="tk-glass" d="M${wx - 2.4} ${-zw1}H${wx + 2.4}V${-zw0}H${wx - 2.4}Z"/>` +
        `<path class="tk-level" data-level="${wx - 2.4},${wx + 2.4},${zw0},${zw1}" d=""/>` +
        `<path class="iso-line" data-tone="mid" d="${ticks}"/></g>`,
    );
  }

  out.push(...roofNozzles);

  const sheet: [number, number, number][] = [];
  for (let i = 0; i <= 8; i++) {
    const a = (62 + i * 6) * RAD;
    sheet.push([Math.cos(a) * (r + 0.4), Math.sin(a) * (r + 0.4), h]);
  }
  const foot = sheet.map(([x, y]): [number, number, number] => [x * 1.02, y * 1.02, 3]).reverse();
  out.push(
    `<path class="tk-sheet" data-sheet="" d="${k.pathOf(
      [...sheet, ...foot].map((p) => at(p)),
      true,
    )}"/>`,
  );

  const inlet = spec.nozzles.find((n) => n.role === "inlet");
  const outlet = spec.nozzles.find((n) => n.role === "outlet");
  if (spec.spout) {
    const [sx, sy, sz] = spec.spout;
    out.push(lamp("inlet", [sx, sy, sz + 12], 1));
  } else if (inlet) {
    const [ix, iy, iz] = tankPort(spec, inlet);
    out.push(lamp("inlet", [ix, iy, iz + inlet.r + 4], 1));
  }
  if (outlet) {
    const [ox, oy, oz] = tankPort(spec, outlet);
    out.push(`<g data-leak="${ox.toFixed(1)},${oy.toFixed(1)},${(oz - outlet.r).toFixed(1)}"></g>`);
  }

  const la = 28 * RAD;
  const lx = Math.cos(la) * (r + 3.4);
  const ly = Math.sin(la) * (r + 3.4);
  const rails: [number, number][] = [
    [lx - Math.sin(la) * 2.6, ly + Math.cos(la) * 2.6],
    [lx + Math.sin(la) * 2.6, ly - Math.cos(la) * 2.6],
  ];
  const ladder: string[] = [];
  for (const [rx, ry] of rails) ladder.push(k.segment([rx, ry, 2], [rx, ry, h + 8], P));
  for (let z = 6; z < h + 6; z += 6)
    ladder.push(
      k.segment(
        [rails[0]?.[0] ?? 0, rails[0]?.[1] ?? 0, z],
        [rails[1]?.[0] ?? 0, rails[1]?.[1] ?? 0, z],
        P,
      ),
    );
  out.push(L(ladder.join(""), { tone: "lo" }));

  const px = spec.panelX ?? 26;
  const py = r + 10;
  out.push(
    slab({ x: px - 15, y: py - 3, w: 30, d: 6, r: 1 }, 0, 2, { tone: "lo" }, 2, 0.3),
    cyl(px - 9, py, 1, 2, 12, { tone: "mid", crease: "none" }, 10),
    cyl(px + 9, py, 1, 2, 12, { tone: "mid", crease: "none" }, 10),
    slab({ x: px - 13, y: py - 1.2, w: 26, d: 3.2, r: 0.8 }, 12, 18, { tone: "mid" }, 2, 0.3),
    hmi(id, py + 2, px - 11.5, px + 11.5, 14.4, 26.6),
  );
  return out.join("");
}

export type { TankSpec };
export { tankPlan, tankPort, tankSvg };
