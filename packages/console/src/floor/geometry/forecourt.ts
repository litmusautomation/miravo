import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

const PLAZA: Plan = { x: -332, y: -228, w: 232, d: 74, r: 2 };
const JOINT = 29;
const PLAZA_H = 1;

const XFMR_PAD: Plan = { x: -86, y: -192, w: 44, d: 36, r: 1.5 };
export const XFMR: Plan = { x: -79, y: -184, w: 30, d: 20, r: 1.5 };
const XFMR_H = 26;
const TRENCH_Y = -150;

export function plazaSvg(K: Kit): string {
  const { k, P, L, slab, cyl } = K;
  const joints: string[] = [];
  for (let x = PLAZA.x + JOINT; x < PLAZA.x + PLAZA.w - 1; x += JOINT)
    joints.push(k.segment([x, PLAZA.y, PLAZA_H], [x, PLAZA.y + PLAZA.d, PLAZA_H], P));
  for (let y = PLAZA.y + JOINT; y < PLAZA.y + PLAZA.d - 1; y += JOINT)
    joints.push(k.segment([PLAZA.x, y, PLAZA_H], [PLAZA.x + PLAZA.w, y, PLAZA_H], P));
  const out = [
    slab(PLAZA, 0, PLAZA_H, { tone: "mid", inner: L(joints.join(""), { tone: "faint" }) }, 3, 0.3),
  ];
  for (const x of [-322, -124])
    out.push(
      slab({ x, y: -216, w: 22, d: 10, r: 1 }, PLAZA_H, 5, { tone: "mid" }, 2, 0.3),
      slab(
        { x: x + 1.6, y: -214.4, w: 18.8, d: 6.8, r: 0.6 },
        PLAZA_H + 5,
        0.6,
        { tone: "lo" },
        2,
        0,
      ),
    );
  for (let x = -316; x < PLAZA.x + PLAZA.w - 8; x += 46)
    out.push(cyl(x, PLAZA.y + PLAZA.d - 4, 1.3, PLAZA_H, 7, { tone: "mid" }, 12));
  return out.join("");
}

export function trenchSvg(K: Kit, toX: number): string {
  const { k, P, L, slab } = K;
  const x0 = XFMR_PAD.x + XFMR_PAD.w;
  const seams: string[] = [];
  for (let x = x0 + 12; x < toX - 4; x += 12)
    seams.push(k.segment([x, TRENCH_Y - 3, 0.6], [x, TRENCH_Y + 3, 0.6], P));
  return slab(
    { x: x0, y: TRENCH_Y - 3.5, w: toX - x0, d: 7, r: 0.4 },
    0,
    0.6,
    { tone: "mid", inner: L(seams.join(""), { tone: "faint" }) },
    2,
    0.1,
  );
}

export function transformerSvg(K: Kit): string {
  const { k, P, L, slab, cyl } = K;
  const { x, y, w, d } = XFMR;
  const base = 1.5;
  const ribs: string[] = [];
  for (let i = 1; i < 12; i++)
    ribs.push(
      k.segment([x + 3 + i * 2, y + d + 5, base + 4], [x + 3 + i * 2, y + d + 5, XFMR_H - 4], P),
    );
  const out = [
    slab(XFMR_PAD, 0, base, { tone: "mid" }, 3, 0.3),
    slab(XFMR, base, XFMR_H, { tone: "mid" }, 2, 0.5),
    slab(
      { x: x + 3, y: y + d, w: w - 6, d: 5, r: 0.6 },
      base + 3,
      XFMR_H - 7,
      { tone: "mid", inner: L(ribs.join(""), { tone: "faint" }) },
      2,
      0.2,
    ),
    slab(
      { x: x - 0.8, y: y - 0.8, w: w + 1.6, d: d + 1.6, r: 1.5 },
      base + XFMR_H,
      1.4,
      { tone: "mid" },
      2,
      0.2,
    ),
  ];
  for (const bx of [x + 7, x + 15, x + 23])
    out.push(
      cyl(bx, y + 5, 1.4, base + XFMR_H + 1.4, 7, { tone: "mid" }, 12),
      cyl(bx, y + 5, 2.2, base + XFMR_H + 1.4, 1.4, { tone: "mid" }, 12),
    );
  for (const by of [y + 5, y + 10, y + 15])
    out.push(cyl(x + w - 3, by, 1, base + XFMR_H + 1.4, 3, { tone: "lo" }, 10));
  return out.join("");
}
