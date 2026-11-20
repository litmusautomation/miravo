import type { Kit } from "../kit/kit";
import type { MeridianPoint } from "../kit/lathe-core";
import { tube } from "./line-parts";

/** Header pressure (bar) that fills the HMI bar and the dial. */
interface CompressorScale {
  readonly barFull: number;
  readonly dialFull: number;
}

/** `id` binds the HMI and the pressure dial; `scale` sets the pressures that read full scale. */
export function compressorSvg(
  K: Kit,
  id: string,
  scale: CompressorScale = { barFull: 10, dialFull: 20 },
): string {
  const { k, G, P, at, S, L, slab, cyl, hmi, screws, dial, faceRule } = K;
  const out: string[] = [];
  const y = -132;
  const z = 24;
  const x0 = -132;
  const len = 92;
  for (const sx of [x0 + 18, x0 + len - 18]) {
    out.push(slab({ x: sx - 4, y: y - 12, w: 8, d: 24, r: 1 }, 0, 10, { tone: "mid" }, 2, 0.4));
    out.push(
      screws(
        [
          [sx - 2, y + 10],
          [sx + 2, y + 10],
        ],
        10,
      ),
    );
  }
  const F = G.frameAlong([x0, y, z], [1, 0, 0]);
  const prof: MeridianPoint[] = [
    [0, 0],
    [1, 7, 1],
    [3, 11, 1],
    [6, 13.4, 1],
    [10, 15, 1],
    [14, 15.6],
    [len - 14, 15.6],
    [len - 10, 15, 1],
    [len - 6, 13.4, 1],
    [len - 3, 11, 1],
    [len - 1, 7, 1],
    [len, 0],
  ];
  out.push(
    S(G.solidOf(prof, F, P), {
      tone: "mid",
      inner: L(
        G.arcOf(F, 14, 15.6, P) + G.arcOf(F, len - 14, 15.6, P) + G.arcOf(F, len / 2, 15.6, P),
        {
          tone: "faint",
        },
      ),
    }),
  );
  out.push(L(G.arcOf(F, 30, 15.6, P) + G.arcOf(F, 44, 15.6, P), { tone: "lo" }));
  out.push(cyl(x0 + len - 16, y, 1, z - 16.2, 3.4, { tone: "mid", crease: "none" }, 12));
  out.push(
    slab(
      { x: x0 + len - 19, y: y - 2.2, w: 6, d: 4.4, r: 0.6 },
      z - 19.8,
      3.6,
      { tone: "mid" },
      2,
      0.2,
    ),
  );
  const led = at([x0 + len - 15.6, y + 2.25, z - 18]);
  out.push(
    `<circle class="sf-drain-led" data-drain-led="" cx="${led[0].toFixed(2)}" cy="${led[1].toFixed(2)}" r="0.4"/>`,
  );
  out.push(`<g class="sf-fx" data-drain="${x0 + len - 13},${y},${z - 19}"></g>`);
  out.push(
    cyl(x0 + 24, y, 2.4, z + 15.4, 4, { tone: "mid" }, 16),
    cyl(x0 + 24, y, 1.4, z + 19.4, 4, { tone: "mid" }, 12),
    cyl(x0 + 24, y, 2.2, z + 23.4, 1.2, { tone: "mid" }, 14),
  );
  out.push(cyl(-60, y, 2, z + 15.4, 8, { tone: "mid" }, 16));
  out.push(dial(id, -60, y, z + 23, 8));
  const mx = x0 + len + 6;
  out.push(slab({ x: mx, y: y - 16, w: 32, d: 32, r: 2 }, 0, 8, { tone: "mid" }, 3, 0.5));
  out.push(screws(k.corners({ x: mx, y: y - 16, w: 32, d: 32 }, 2.6), 8));
  const FM = G.frameAlong([mx + 2, y - 2, 18], [1, 0, 0]);
  out.push(
    S(
      G.solidOf(
        [
          [0, 8],
          [1, 9],
          [24, 9],
          [25, 8],
        ],
        FM,
        P,
      ),
      {
        tone: "mid",
        inner: k.fadedSvg(G.ribsOf(FM, 1, 24, 9, 20, P, { fade: [0.1, 0.55], seams: true }), {
          tone: "lo",
        }),
      },
    ),
  );
  out.push(S(G.disc(25, 28, 7, FM, P), { tone: "mid" }));
  // the rotor hook the compressor driver animates: shaft point, rotor radius, span along the shaft, full-scale header bar
  out.push(
    `<path class="iso-line" data-tone="lo" data-spin="comp" data-shaft="${mx + 2},${y - 2},18" data-radius="7" data-span="${(mx + 2 + 25.3).toFixed(1)},${(mx + 2 + 27.7).toFixed(1)}" data-header-full="${scale.barFull}" data-dial-full="${scale.dialFull}" data-relief="${x0 + 24},${y},${z + 25}" data-crank="${mx + 12},${y - 2},32" d=""/>`,
  );
  out.push(slab({ x: mx + 10, y: y + 7, w: 10, d: 7, r: 1 }, 8, 6, { tone: "mid" }, 2, 0.3));
  out.push(cyl(x0 + len - 12, y, 2.2, 39, 1.4, { tone: "mid" }, 16));
  out.push(
    tube(
      K,
      [
        [mx + 15, y + 10.5, 14],
        [mx + 15, y + 10.5, 52],
        [mx + 15, y, 52],
        [x0 + len - 12, y, 52],
        [x0 + len - 12, y, 40.4],
      ],
      1,
      "mid",
      4,
      "air",
      [false, false],
    ),
  );
  out.push(slab({ x: x0 + 30, y: y + 18, w: 30, d: 8, r: 1 }, 0, 24, { tone: "mid" }, 2, 0.4));
  out.push(hmi(id, y + 26, x0 + 32, x0 + 58, 7, 22));
  out.push(faceRule(y + 26, x0 + 32, 3, 18, 2.4));
  const FO = G.frameAlong([x0 + 22, y + 15, z], [0, 1, 0]);
  out.push(
    S(G.disc(0, 2, 3, FO, P), { tone: "mid" }),
    S(G.disc(2, 3, 3.6, FO, P), { tone: "mid" }),
  );
  return out.join("");
}
