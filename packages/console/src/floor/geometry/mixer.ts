/**
 * Flash-mix drive: a motor on a walkway bridge across a basin and a vertical shaft into the water
 * (the paddle turns out of sight below the surface). Drawn at a local origin (the basin centre on
 * the floor, z = 0). Hooks the mixer driver animates: `data-spin="motor"` (shaft stripes) and
 * `data-swirl` (the water surface).
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec2 } from "../kit/types";

function hull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: readonly Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const p of list) {
      while (
        out.length >= 2 &&
        cross(out[out.length - 2] as Vec2, out[out.length - 1] as Vec2, p) <= 0
      )
        out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half([...pts].reverse())];
}

interface MixerSpec {
  readonly half: number;
  readonly rimZ: number;
  readonly waterZ: number;
}

function mixerPlan(spec: MixerSpec): Plan {
  return { x: -spec.half - 8, y: -8, w: spec.half * 2 + 16, d: 16, r: 2 };
}

function mixerSvg(K: Kit, id: string, spec: MixerSpec): string {
  const { k, P, L, slab, cyl, screws, hmi } = K;
  const { half, rimZ, waterZ } = spec;
  const deck = rimZ + 3;
  const out: string[] = [];
  const shaftTop = deck;
  const opening = k
    .roundedPlan({ x: -half, y: -half, w: half * 2, d: half * 2, r: 3 }, 6)
    .map((p) => k.iso([p[0], p[1], rimZ], P));
  out.push(
    `<clipPath id="bore-${id}"><path d="${k.pathOf(hull([...opening, ...opening.map(([x, y]): Vec2 => [x, y - 400])]), true)}"/></clipPath>`,
  );
  out.push(cyl(0, 0, 3.2, shaftTop - 3, 3, { tone: "mid" }, 16));
  out.push(`<g clip-path="url(#bore-${id})">`);
  out.push(L(k.ring(0, 0, 2.8, waterZ, P, 18), { tone: "faint" }));
  out.push(`<path class="tk-swirl" data-swirl="0,0,${waterZ},${half - 12}" d=""/>`);
  out.push(cyl(0, 0, 1.8, waterZ, shaftTop - 3 - waterZ, { tone: "mid", crease: "none" }, 12));
  out.push(
    `<path class="iso-line" data-tone="lo" data-spin="motor" data-shaft="0,0,0" data-radius="1.8" data-span="${waterZ},${shaftTop - 3}" d=""/>`,
  );
  out.push("</g>");
  out.push(
    slab({ x: -half - 8, y: -6, w: half * 2 + 16, d: 12, r: 1 }, rimZ, 3, { tone: "mid" }, 2, 0.4),
  );
  out.push(
    L(
      k.lineOnTop([-half - 6, -4.8], [half + 6, -4.8], rimZ + 3.2, P) +
        k.lineOnTop([-half - 6, 4.8], [half + 6, 4.8], rimZ + 3.2, P),
      { tone: "faint" },
    ),
  );
  out.push(
    screws(
      [
        [-half - 5, 0],
        [half + 5, 0],
      ],
      deck,
    ),
  );
  const rails: string[] = [];
  for (const x of [-half - 6, -half / 2, 0, half / 2, half + 6]) {
    for (const y of [-6, 6]) rails.push(k.segment([x, y, deck], [x, y, deck + 8], P));
  }
  for (const y of [-6, 6])
    rails.push(k.segment([-half - 6, y, deck + 8], [half + 6, y, deck + 8], P));
  out.push(L(rails.join(""), { tone: "lo" }));
  out.push(cyl(0, 0, 7, deck, 8, { tone: "mid" }, 28));
  out.push(cyl(0, 0, 10, deck + 8, 18, { tone: "mid", crease: "faint" }, 32));
  const fins: string[] = [];
  for (let a = -0.5; a < 2.9; a += 0.32)
    fins.push(
      k.segment(
        [Math.cos(a) * 10.2, Math.sin(a) * 10.2, deck + 10],
        [Math.cos(a) * 10.2, Math.sin(a) * 10.2, deck + 24],
        P,
      ),
    );
  out.push(L(fins.join(""), { tone: "faint" }));
  out.push(
    cyl(0, 0, 10.6, deck + 26, 2.4, { tone: "mid" }, 32),
    cyl(0, 0, 6, deck + 28.4, 1.4, { tone: "lo" }, 24),
  );
  out.push(slab({ x: 9, y: -3, w: 6, d: 6, r: 1 }, deck + 12, 7, { tone: "mid" }, 2, 0.3));
  out.push(
    slab({ x: half - 4, y: 10, w: 20, d: 4, r: 0.8 }, rimZ + 3, 15, { tone: "mid" }, 2, 0.3),
    hmi(id, 14, half - 2, half + 14, rimZ + 5.4, rimZ + 16.6),
  );
  return out.join("");
}

export { mixerPlan, mixerSvg };
