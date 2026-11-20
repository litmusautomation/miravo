import type { Kit } from "../kit/kit";

export function floorFlange(K: Kit, x: number, y: number, r: number): string {
  return (
    K.cyl(x, y, r + 2.2, 0, 0.8, { tone: "mid" }, 24) +
    K.screws(
      [0, 1, 2, 3].map((i): [number, number] => [
        x + Math.cos(i * 1.571 + 0.785) * (r + 1.3),
        y + Math.sin(i * 1.571 + 0.785) * (r + 1.3),
      ]),
      0.8,
    )
  );
}

export function valve(K: Kit, x: number, y: number, z: number): string {
  const { P, k, L, cyl } = K;
  const out = [
    cyl(
      x,
      y,
      3.8,
      z,
      6,
      { tone: "mid", inner: L(k.sideArc(x, y, 3.8, z + 3, P, 20), { tone: "faint" }) },
      24,
    ),
  ];
  out.push(
    cyl(x, y, 4.6, z - 0.8, 0.8, { tone: "mid" }, 24),
    cyl(x, y, 4.6, z + 6, 0.8, { tone: "mid" }, 24),
  );
  return out.join("");
}

/**
 * A valve's stem and handwheel, apart from its body so a line that rises from the valve's top flange
 * can draw between them: the wheel stands toward the viewer and paints over that line.
 */
export function valveStem(K: Kit, x: number, y: number, z: number): string {
  const { k, G, P, S, L } = K;
  const F = G.frameAlong([x, y, z + 3], [0, 1, 0]);
  const out: string[] = [];
  out.push(
    S(G.disc(3.6, 5.8, 2.6, F, P), { tone: "mid" }),
    S(G.disc(5.8, 10.6, 0.9, F, P), { tone: "mid" }),
    S(G.disc(10.6, 12.2, 1.7, F, P), { tone: "mid" }),
    S(G.disc(11.2, 12, 4.4, F, P), { tone: "lo" }),
  );
  const wy = y + 11.4;
  const hub: [number, number, number] = [x, wy, z + 3];
  const spokes = [0, 1, 2]
    .map((i) =>
      k.segment(hub, [x + Math.cos(i * 2.094) * 4.2, wy, z + 3 + Math.sin(i * 2.094) * 4.2], P),
    )
    .join("");
  out.push(
    `<g class="sf-wheel">${L(k.sideRing(hub, 4.4, "y", P) + k.sideRing(hub, 3.8, "y", P) + spokes, { tone: "mid" })}</g>`,
  );
  return out.join("");
}

export function faceDial(face: string, name: string, x: number, z: number, r: number): string {
  const ticks = Array.from({ length: 7 }, (_, i) => {
    const a = -Math.PI * 0.75 + (i / 6) * Math.PI * 1.5;
    const p = (k: number) =>
      `${(x + Math.sin(a) * r * k).toFixed(2)} ${(-z - Math.cos(a) * r * k).toFixed(2)}`;
    return `M${p(5 / 7)}L${p(0.881)}`;
  }).join("");
  return `<g transform="${face}"><circle class="sf-dial-face" cx="${x}" cy="${-z}" r="${r}"/><circle class="iso-line" data-tone="mid" fill="none" cx="${x}" cy="${-z}" r="${(r * 1.095).toFixed(2)}"/><path class="iso-line" data-tone="lo" d="${ticks}"/><path class="iso-line sf-needle" data-tone="lit" data-needle="${name}" data-face="${x},${z},${r}" d=""/><circle class="iso-line" data-tone="mid" cx="${x}" cy="${-z}" r="0.5"/></g>`;
}
