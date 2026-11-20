import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

export function padSvg(K: Kit, plan: Plan, h = 1.6): string {
  const { k, P, L, slab, screws } = K;
  return (
    slab(plan, 0, h, { tone: "mid" }, 3, 0.4) +
    L(k.planOutline(k.insetPlan(plan, 3), h, P, 3), { tone: "faint" }) +
    screws(k.corners(plan, 4), h)
  );
}

/**
 * Louvres and doors on a wall's face: on a `south` wall `u` is the world x, on an `east` wall the
 * distance north from its south end; heights are above the floor and always inside the wall.
 */
interface WallFeatures {
  readonly louvres?: readonly (readonly [number, number])[];
  readonly doors?: readonly (readonly [number, number])[];
}

/**
 * A wall with its coping, cut away on the camera's side: `south` faces +y (its length runs along
 * x), `east` faces +x (its length runs along y, `u` counted north from its south end).
 */
export function wallSvg(
  K: Kit,
  plan: Plan,
  h: number,
  face: "south" | "east",
  { louvres = [], doors = [] }: WallFeatures = {},
): string {
  const { k, P, L, slab } = K;
  const out = [
    slab(plan, 0, h, { tone: "mid" }, 2, 0.3),
    slab(
      { x: plan.x - 0.6, y: plan.y - 0.6, w: plan.w + 1.2, d: plan.d + 1.2, r: 0.3 },
      h,
      1.4,
      { tone: "mid" },
      2,
      0.2,
    ),
  ];
  const frame =
    face === "south"
      ? K.front(plan.y + plan.d)
      : k.sideMatrix([plan.x + plan.w, plan.y + plan.d], 0, P, "right");
  const mark: string[] = [];
  for (const [a, b] of louvres) {
    const [u0, u1] = [a, b];
    mark.push(`<path class="cr-grille" d="M${u0} ${-(h - 9)}H${u1}V${-13}H${u0}Z"/>`);
    const slats: string[] = [];
    for (let z = 16; z < h - 9; z += 3) slats.push(`M${u0 + 1} ${-z}H${u1 - 1}`);
    mark.push(L(slats.join(""), { tone: "lo" }));
  }
  for (const [a, b] of doors) {
    const [u0, u1] = [a, b];
    mark.push(`<path class="cr-door" d="M${u0} ${-1}H${u1}V${-(h - 16)}H${u0}Z"/>`);
    mark.push(
      L(`M${u0 - 1.2} 0V${-(h - 14.8)}H${u1 + 1.2}V0M${u0 - 1.2} ${-1}H${u1 + 1.2}`, {
        tone: "lo",
      }),
    );
    mark.push(`<circle class="sf-screw" cx="${u1 - 2.4}" cy="${-(h / 2 - 4)}" r="0.7"/>`);
  }
  if (mark.length) out.push(`<g transform="${frame}">${mark.join("")}</g>`);
  return out.join("");
}

/**
 * The closed electrical room: a steel-clad block with a door and louvres on its south face and the
 * gland plate on its east face where the generator's conduit enters (`gland` is its height and the
 * y it stands at).
 */
export function electricalRoomSvg(
  K: Kit,
  plan: Plan,
  h: number,
  gland: { readonly y: number; readonly z: number },
): string {
  const { k, P, L, slab, screws } = K;
  const east = plan.x + plan.w;
  const out = [
    wallSvg(K, plan, h, "south", {
      doors: [[plan.x + 8, plan.x + 22]],
      louvres: [[plan.x + 30, plan.x + 46]],
    }),
  ];
  out.push(
    slab(
      { x: plan.x + plan.w - 18, y: plan.y + 8, w: 10, d: 8, r: 0.8 },
      h + 1.4,
      4,
      { tone: "mid" },
      2,
      0.3,
    ),
  );
  const face = k.sideMatrix([east, plan.y + plan.d], 0, P, "right");
  const u = plan.y + plan.d - gland.y;
  out.push(
    `<g transform="${face}"><path class="sf-plate" d="M${u - 7} ${-(gland.z + 7)}H${u + 7}V${-(gland.z - 7)}H${u - 7}Z"/>${L(
      `M${u - 7} ${-(gland.z + 7)}H${u + 7}V${-(gland.z - 7)}H${u - 7}Z`,
      { tone: "lo" },
    )}</g>`,
    screws(
      [
        [east + 0.05, gland.y - 5.6],
        [east + 0.05, gland.y + 5.6],
      ],
      gland.z + 5.6,
    ),
    screws(
      [
        [east + 0.05, gland.y - 5.6],
        [east + 0.05, gland.y + 5.6],
      ],
      gland.z - 5.6,
    ),
  );
  return out.join("");
}

interface FlueBracket {
  readonly z: number;
  readonly toX: number;
}

export function flueSvg(
  K: Kit,
  [x, y]: readonly [number, number],
  r: number,
  z0: number,
  z1: number,
  brackets: readonly FlueBracket[],
): string {
  const { k, P, L, slab, cyl } = K;
  const out: string[] = [];
  const joints: number[] = [];
  for (let z = z0 + 48; z < z1 - 12; z += 48) joints.push(z);
  const seams = joints.map((z) => k.sideArc(x, y, r, z, P, 24)).join("");
  out.push(cyl(x, y, r, z0, z1 - z0, { tone: "mid", inner: L(seams, { tone: "faint" }) }, 28));
  for (const z of joints) out.push(cyl(x, y, r + 1.2, z - 0.8, 1.6, { tone: "mid" }, 28));
  for (const b of brackets) {
    out.push(
      slab(
        { x: b.toX, y: y - 0.9, w: x - r - b.toX, d: 1.8, r: 0.3 },
        b.z - 0.9,
        1.8,
        { tone: "mid" },
        2,
        0.1,
      ),
      slab(
        { x: b.toX - 1.2, y: y - 3.5, w: 1.2, d: 7, r: 0.3 },
        b.z - 3.5,
        7,
        { tone: "mid" },
        2,
        0.1,
      ),
      cyl(x, y, r + 0.9, b.z - 1.1, 2.2, { tone: "mid" }, 28),
    );
  }
  for (const a of [0, 2.1, 4.2])
    out.push(
      cyl(
        x + Math.cos(a) * (r - 1.4),
        y + Math.sin(a) * (r - 1.4),
        0.5,
        z1,
        3,
        { tone: "lo", crease: "none" },
        8,
      ),
    );
  out.push(cyl(x, y, r + 2.2, z1 + 3, 1.2, { tone: "mid" }, 28));
  return out.join("");
}
