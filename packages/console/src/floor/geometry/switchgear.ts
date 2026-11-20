import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

const BAY_W = 16;
const CABINET_H = 56;
const BAYS = 3;

function door(K: Kit, face: number, x0: number, kind: number): string {
  const { faceRule } = K;
  const w = BAY_W - 3;
  const z0 = 5;
  const z1 = CABINET_H - 12;
  const left = x0 + 1.5;
  const body = `<g transform="${K.front(face)}"><path class="iso-line" data-tone="lo" d="M${left} ${-z1}H${left + w}V${-z0}H${left}Z"/>`;
  let inner = "";
  if (kind === 0) {
    inner += `<path class="sf-plate" d="M${left + 2} ${-(z1 - 3)}H${left + w - 2}V${-(z1 - 19)}H${left + 2}Z"/>`;
    inner += `<path class="iso-line" data-tone="mid" d="M${left + 4} ${-(z1 - 6)}H${left + w / 2}M${left + w - 4} ${-(z1 - 6)}H${left + w / 2}M${left + w / 2} ${-(z1 - 6)}V${-(z1 - 16)}"/>`;
  } else if (kind === 1) {
    for (let i = 0; i < 3; i++)
      inner += `<path class="sf-plate" d="M${left + 2} ${-(z1 - 4 - i * 9)}H${left + w - 2}V${-(z1 - 10 - i * 9)}H${left + 2}Z"/><path class="iso-line" data-tone="mid" d="M${left + w / 2 - 2} ${-(z1 - 7 - i * 9)}H${left + w / 2 + 2}"/>`;
  } else {
    for (let i = 0; i < 8; i++)
      inner += `<path class="iso-line" data-tone="faint" d="M${left + 2} ${-(z1 - 3 - i * 2.4)}H${left + w - 2}"/>`;
  }
  const handle = `<path class="iso-line" data-tone="hi" d="M${left + w - 2.6} ${-(z0 + 14)}V${-(z0 + 22)}"/>`;
  return `${body}${inner}${handle}</g>${faceRule(face, left + 2, 7, w - 4, 4)}`;
}

export function switchgearSvg(K: Kit, plan: Plan, wallX: number): string {
  const { k, P, L, slab, cyl, screws } = K;
  const out: string[] = [];
  const south = plan.y + plan.d;
  out.push(
    slab(
      { x: plan.x - 2, y: plan.y - 2, w: plan.w + 4, d: plan.d + 4, r: 1 },
      0,
      2,
      { tone: "lo" },
      2,
      0.2,
    ),
  );
  for (let i = 0; i < BAYS; i++) {
    const x0 = plan.x + i * BAY_W;
    const bay: Plan = { x: x0, y: plan.y, w: BAY_W, d: plan.d, r: 0.6 };
    out.push(slab(bay, 2, CABINET_H - 2, { tone: "mid" }, 2, 0.4));
    out.push(
      slab(
        { x: x0 + 1, y: plan.y + 1, w: BAY_W - 2, d: plan.d - 2, r: 0.6 },
        CABINET_H,
        3,
        { tone: "mid" },
        2,
        0.3,
      ),
    );
    out.push(
      L(
        k.segment(
          [x0 + 4, south - 4, CABINET_H + 3.2],
          [x0 + BAY_W - 4, south - 4, CABINET_H + 3.2],
          P,
        ),
        {
          tone: "faint",
        },
      ),
      cyl(x0 + 3, plan.y + 4, 1, CABINET_H + 3, 2, { tone: "mid" }, 10),
      cyl(x0 + BAY_W - 3, plan.y + 4, 1, CABINET_H + 3, 2, { tone: "mid" }, 10),
    );
    out.push(door(K, south, x0, i));
    out.push(
      screws(
        [
          [x0 + 1.4, south - 0.2],
          [x0 + BAY_W - 1.4, south - 0.2],
        ],
        CABINET_H - 2,
      ),
    );
  }
  const tx = plan.x + plan.w - 8;
  const ty = plan.y + plan.d / 2 - 4;
  const tz = CABINET_H + 3.4;
  const rungs: string[] = [];
  for (let x = tx + 2; x < wallX - 1; x += 3)
    rungs.push(k.segment([x, ty + 0.6, tz + 0.6], [x, ty + 7.4, tz + 0.6], P));
  out.push(
    slab({ x: tx, y: ty, w: wallX - tx, d: 0.9, r: 0.2 }, tz, 2, { tone: "mid" }, 2, 0.1),
    slab({ x: tx, y: ty + 7.1, w: wallX - tx, d: 0.9, r: 0.2 }, tz, 2, { tone: "mid" }, 2, 0.1),
    L(rungs.join(""), { tone: "mid" }),
    cyl(wallX - 6, ty + 4, 0.9, 0, tz, { tone: "mid", crease: "none" }, 10),
    slab({ x: wallX - 8.6, y: ty + 1.4, w: 5.2, d: 5.2, r: 0.5 }, 0, 1.2, { tone: "lo" }, 2, 0.1),
    slab(
      { x: wallX - 1.6, y: ty - 0.6, w: 1.6, d: 9.2, r: 0.3 },
      tz - 1,
      4,
      { tone: "mid" },
      2,
      0.1,
    ),
  );
  return out.join("");
}
