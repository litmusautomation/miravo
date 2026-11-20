import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { faceDial } from "./util-parts";

const HALF_D = 15;
const BASE_H = 3;
const CASING_H = 28;
const TOP = BASE_H + CASING_H;

const SECTIONS = [0, 0.18, 0.4, 0.6, 0.74, 1] as const;

const AHU_MOTOR_LEN = 34;

/**
 * How a unit differs from the cleanroom's: `stubHalf` is half the gap between its coil's two stubs;
 * `humidifier: false` leaves the steam section blank (no stub, no lamp); `filterGauge: false` leaves
 * off the filter's pressure dial; `fanHook` is the attribute the runtime finds the plug fan by
 * (`data-vfan` is the motor-driven fan hook, which also marks where heat and smoke rise);
 * `motor` bolts the fan's induction motor to the east end of the casing, coupled to the fan
 * section through a guarded shaft.
 */
interface AhuOptions {
  readonly stubHalf?: number;
  readonly humidifier?: boolean;
  readonly filterGauge?: boolean;
  readonly fanHook?: "data-fan" | "data-vfan";
  readonly motor?: boolean;
}

export function ahuPorts(len: number, stubHalf = 4) {
  const x = (f: number) => -len / 2 + len * f;
  const mid = (i: number) => (x(SECTIONS[i] ?? 0) + x(SECTIONS[i + 1] ?? 0)) / 2;
  return {
    intake: [mid(0), -HALF_D, BASE_H + 14] as Vec3,
    chwSupply: [mid(2) - stubHalf, -6, TOP + 4] as Vec3,
    chwReturn: [mid(2) + stubHalf, -6, TOP + 4] as Vec3,
    steam: [mid(3), -6, TOP + 4] as Vec3,
    discharge: [mid(4), HALF_D + 3, TOP - 9] as Vec3,
  };
}

export const ahuPlan = (len: number, motor = false): Plan => ({
  x: -len / 2,
  y: -HALF_D - 1,
  w: len + (motor ? AHU_MOTOR_LEN : 0),
  d: HALF_D * 2 + 2,
  r: 2,
});

function motorSvg(K: Kit, len: number): string {
  const { G, P, S, slab } = K;
  const x0 = len / 2 - 1;
  const mz = BASE_H + 14;
  const FG = G.frameAlong([x0, 0, mz], [1, 0, 0]);
  const FM = G.frameAlong([x0 + 10, 0, mz], [1, 0, 0]);
  return [
    slab({ x: x0, y: -12, w: AHU_MOTOR_LEN, d: 24, r: 1 }, 0, BASE_H, { tone: "lo" }, 2, 0),
    slab(
      { x: x0 + 12, y: -9, w: 17, d: 18, r: 1 },
      BASE_H,
      mz - 7.4 - BASE_H,
      { tone: "lo" },
      2,
      0,
    ),
    S(G.disc(0, 9.5, 4.6, FG, P), { tone: "mid", crease: "lo" }),
    S(
      G.solidOf(
        [
          [0, 6.2],
          [1.6, 7.4],
          [21, 7.4],
          [22.6, 6.2],
        ],
        FM,
        P,
      ),
      {
        tone: "mid",
        inner: K.k.fadedSvg(G.ribsOf(FM, 1.6, 21, 7.4, 16, P, { fade: [0.1, 0.55], seams: true }), {
          tone: "lo",
        }),
      },
    ),
    S(G.disc(22.6, 26.4, 5.6, FM, P), { tone: "mid" }),
    slab({ x: x0 + 17, y: -4.2, w: 9, d: 8.4, r: 0.8 }, mz + 7, 4.4, { tone: "mid" }, 2, 0.3),
  ].join("");
}

export function ahuSvg(K: Kit, id: string, len: number, opts: AhuOptions = {}): string {
  const { k, G, P, S, L, D, slab, cyl, hmi, at } = K;
  const {
    stubHalf = 4,
    humidifier = true,
    filterGauge = true,
    fanHook = "data-fan",
    motor = false,
  } = opts;
  const x = (f: number) => -len / 2 + len * f;
  const ports = ahuPorts(len, stubHalf);
  const out: string[] = [];
  out.push(
    slab(
      { x: -len / 2, y: -HALF_D - 1, w: len, d: HALF_D * 2 + 2, r: 1 },
      0,
      BASE_H,
      { tone: "lo" },
      2,
      0,
    ),
  );
  const box = { x: -len / 2 + 1, y: -HALF_D, w: len - 2, d: HALF_D * 2, r: 1.2 };
  const seams = SECTIONS.slice(1, -1)
    .map(
      (f) =>
        k.segment([x(f), HALF_D, BASE_H], [x(f), HALF_D, TOP], P) +
        k.segment([x(f), HALF_D, TOP], [x(f), -HALF_D, TOP], P),
    )
    .join("");
  out.push(
    S(k.slabOf(box, BASE_H, CASING_H, P, 2, 0.5), {
      tone: "mid",
      inner: L(seams, { tone: "faint" }),
    }),
  );

  const face = K.front(HALF_D);
  const [f0, f1] = [x(SECTIONS[1]) + 2, x(SECTIONS[2]) - 2];
  out.push(
    `<g transform="${face}"><path class="iso-line" data-tone="lo" fill="none" d="M${f0} ${-(BASE_H + 3)}H${f1}V${-(TOP - 3)}H${f0}Z"/>` +
      `<path class="sf-grime" data-foul="" style="opacity:0" d="M${f0 + 0.5} ${-(BASE_H + 3.5)}H${f1 - 0.5}V${-(TOP - 3.5)}H${f0 + 0.5}Z"/></g>`,
  );
  out.push(
    D(
      [BASE_H + 9, TOP - 9].map((z) => at([f1 - 2, HALF_D, z])),
      { size: 0.4 },
    ),
  );
  if (filterGauge) out.push(faceDial(face, `${id}:hepa`, (f0 + f1) / 2 - 2, TOP - 9, 3));
  if (humidifier) {
    const hum = at([ports.steam[0], HALF_D, BASE_H + 8]);
    out.push(
      `<circle class="cr-lamp" data-hum="" cx="${hum[0].toFixed(2)}" cy="${hum[1].toFixed(2)}" r="${(0.8 * P.scale).toFixed(2)}"/>`,
    );
  }
  out.push(hmi(id, HALF_D, x(SECTIONS[2]) + 2, x(SECTIONS[3]) - 2, BASE_H + 4, TOP - 4));

  const collar = (p: Vec3, r: number) => {
    const F = G.frameAlong([p[0], p[1], TOP], [0, 0, 1]);
    return (
      S(G.disc(0, p[2] - TOP - 1.4, r, F, P), { tone: "mid" }) +
      S(G.disc(p[2] - TOP - 1.4, p[2] - TOP, r + 1.2, F, P), { tone: "mid" })
    );
  };
  out.push(collar(ports.chwSupply, 1.8), collar(ports.chwReturn, 1.8));
  if (humidifier) out.push(collar(ports.steam, 1.6));
  const fx = (x(SECTIONS[4]) + x(SECTIONS[5])) / 2;
  const fr = Math.min(10, (x(SECTIONS[5]) - x(SECTIONS[4])) / 2 - 3);
  out.push(cyl(fx, 0, fr + 1, TOP, 1.4, { tone: "mid" }, 40));
  out.push(L(k.ring(fx, 0, fr - 1, TOP + 1.4, P, 40), { tone: "lo" }));
  const motorAt = `${len / 2 + 14},0,${BASE_H + 14}`;
  const marks =
    fanHook === "data-vfan"
      ? ` data-axis="z" data-top="${len / 2 + 18},0,${BASE_H + 22}" data-bearing="${motorAt}"`
      : "";
  out.push(
    `<path class="iso-line" data-tone="mid" ${fanHook}="${fx},0,${TOP + 1.4},${fr - 1}"${marks} d=""/>`,
  );
  out.push(L(k.ring(fx, 0, 2, TOP + 1.4, P, 16), { tone: "mid" }));

  const [dx, dy, dz] = ports.discharge;
  const FD = G.frameAlong([dx, HALF_D, dz], [0, 1, 0]);
  out.push(
    S(G.disc(0, dy - HALF_D - 1.4, 3, FD, P), { tone: "mid" }),
    S(G.disc(dy - HALF_D - 1.4, dy - HALF_D, 4.2, FD, P), { tone: "mid" }),
  );
  if (motor) out.push(motorSvg(K, len));
  return out.join("");
}
