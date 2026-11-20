import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

const HALL_H = 64;
export const HALL_ENTRY_PLATE = 2.2;

interface HallEntry {
  readonly x: number;
  readonly z: number;
  /** Radius of the pipe that enters. */
  readonly r: number;
}

export function dataHallSvg(K: Kit, plan: Plan, entries: readonly HallEntry[]): string {
  const { k, G, P, S, L, D, slab, cyl } = K;
  const out: string[] = [];
  const south = plan.y + plan.d;
  const east = plan.x + plan.w;
  const faint = (d: string): string => L(d, { tone: "faint" });
  const seams: string[] = [];
  for (let x = plan.x + 11; x < east - 4; x += 11)
    seams.push(k.segment([x, south, 3], [x, south, HALL_H - 9], P));
  for (let y = plan.y + 11; y < south - 4; y += 11)
    seams.push(k.segment([east, y, 3], [east, y, HALL_H - 9], P));
  const louvres: string[] = [];
  for (const z of [HALL_H - 7, HALL_H - 5, HALL_H - 3]) {
    louvres.push(k.segment([plan.x + 4, south, z], [east - 4, south, z], P));
    louvres.push(k.segment([east, plan.y + 4, z], [east, south - 4, z], P));
  }
  out.push(
    slab(
      { x: plan.x - 1.6, y: plan.y - 1.6, w: plan.w + 3.2, d: plan.d + 3.2, r: 2 },
      0,
      3,
      { tone: "lo" },
      2,
      0.3,
    ),
  );
  out.push(
    S(k.slabOf(plan, 0, HALL_H, P, 2, 0.6), {
      tone: "lo",
      inner:
        faint(seams.join("")) +
        L(louvres.join(""), { tone: "lo" }) +
        faint(k.sideSeam(plan, 3, P, 2)),
    }),
  );
  out.push(L(k.planOutline(k.insetPlan(plan, 2), HALL_H, P, 2), { tone: "lo" }));
  const roof = (x: number, y: number, w: number, d: number, h: number): void => {
    out.push(
      slab({ x: x - 1, y: y - 1, w: w + 2, d: d + 2, r: 1 }, HALL_H, 3, { tone: "lo" }, 2, 0.3),
    );
    out.push(slab({ x, y, w, d, r: 1 }, HALL_H + 3, h, { tone: "mid" }, 2, 0.3));
    const ls: string[] = [];
    for (let z = HALL_H + 5; z < HALL_H + 3 + h - 1; z += 2.4)
      ls.push(k.segment([x + 2, y + d, z], [x + w - 2, y + d, z], P));
    out.push(L(ls.join(""), { tone: "faint" }));
    const top = HALL_H + 3 + h;
    for (const fx of [x + w * 0.3, x + w * 0.7]) {
      const fy = y + d / 2;
      const sp: string[] = [
        k.ring(fx, fy, d * 0.36, top, P, 24),
        k.ring(fx, fy, d * 0.16, top, P, 16),
      ];
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        sp.push(
          k.segment(
            [fx + Math.cos(a) * d * 0.16, fy + Math.sin(a) * d * 0.16, top],
            [fx + Math.cos(a) * d * 0.36, fy + Math.sin(a) * d * 0.36, top],
            P,
          ),
        );
      }
      out.push(L(sp.join(""), { tone: "mid" }));
    }
  };
  roof(plan.x + 12, plan.y + plan.d - 52, 34, 18, 10);
  roof(plan.x + 60, plan.y + plan.d - 44, 34, 18, 10);
  out.push(
    cyl(plan.x + plan.w - 16, plan.y + 22, 4, HALL_H, 11, { tone: "mid" }, 20),
    cyl(plan.x + plan.w - 16, plan.y + 22, 5, HALL_H + 10.4, 1.6, { tone: "mid" }, 20),
    slab(
      { x: plan.x + 14, y: plan.y + 14, w: 14, d: 10, r: 0.8 },
      HALL_H,
      5,
      { tone: "mid" },
      2,
      0.3,
    ),
  );
  const dx = plan.x + 6;
  const dw = 22;
  const dh = 30;
  out.push(
    slab({ x: dx - 1.4, y: south, w: dw + 2.8, d: 0.8, r: 0.2 }, 0, dh + 1.8, { tone: "lo" }, 2, 0),
    `<g transform="${K.front(south + 0.9)}"><path class="sf-plate" d="M${dx} ${-dh}H${dx + dw}V0H${dx}Z"/>${Array.from(
      { length: 9 },
      (_, i) => `<path class="iso-line" data-tone="faint" d="M${dx} ${-(3 + i * 3)}H${dx + dw}"/>`,
    ).join("")}<path class="iso-line" data-tone="mid" d="M${dx} ${-dh}H${dx + dw}V0H${dx}Z"/></g>`,
    slab({ x: dx, y: south + 0.8, w: dw, d: 1, r: 0.2 }, 0, 2.4, { tone: "mid" }, 2, 0),
  );
  out.push(slab({ x: dx - 1, y: south, w: dw + 2, d: 0.9, r: 0.2 }, 38, 16, { tone: "lo" }, 2, 0));
  const slats: string[] = [];
  for (let z = 40; z < 53.5; z += 1.8)
    slats.push(k.segment([dx + 0.6, south + 0.9, z], [dx + dw - 0.6, south + 0.9, z], P));
  out.push(L(slats.join(""), { tone: "mid" }));
  out.push(cyl(dx + dw + 3.6, south + 1.2, 1.2, 28, 2.2, { tone: "mid" }, 10));
  const ey = plan.y + 36;
  out.push(
    slab({ x: east, y: ey - 1.2, w: 0.9, d: 12.4, r: 0.2 }, 0, 25, { tone: "lo" }, 2, 0),
    slab({ x: east + 0.9, y: ey, w: 0.5, d: 10, r: 0.2 }, 0, 22.4, { tone: "mid" }, 2, 0),
    slab({ x: east, y: ey - 3, w: 4.4, d: 16, r: 0.4 }, 26, 1.4, { tone: "mid" }, 2, 0.2),
    cyl(east + 1.4, ey + 12.4, 1.1, 14, 2, { tone: "mid" }, 10),
  );
  out.push(
    L(
      k.segment([east + 1.4, ey + 1.2, 13], [east + 1.4, ey + 1.2, 19], P) +
        k.segment([east + 1.4, ey + 2, 3], [east + 1.4, ey + 9, 3], P),
      { tone: "hi" },
    ),
  );
  const ly = plan.y + 72;
  out.push(slab({ x: east, y: ly, w: 0.9, d: 30, r: 0.2 }, 22, 26, { tone: "lo" }, 2, 0));
  const slatsE: string[] = [];
  for (let z = 24; z < 47.5; z += 1.8)
    slatsE.push(k.segment([east + 0.9, ly + 1.4, z], [east + 0.9, ly + 28.6, z], P));
  out.push(L(slatsE.join(""), { tone: "mid" }));
  for (const { x, z, r } of entries) {
    const F = G.frameAlong([x, south, z], [0, 1, 0]);
    out.push(
      S(G.disc(0, 1.2, r + 2.8, F, P), { tone: "mid" }),
      S(G.disc(1.2, HALL_ENTRY_PLATE, r + 1.4, F, P), { tone: "mid" }),
      D(
        [0, 1, 2, 3, 4, 5].map((i) =>
          K.at([x + Math.cos(i * 1.047) * (r + 2), south + 1.2, z + Math.sin(i * 1.047) * (r + 2)]),
        ),
        { size: 0.4 },
      ),
    );
  }
  return out.join("");
}
