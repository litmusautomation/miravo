/**
 * A curing room in world coordinates: its rack grid (every slot drawn, the runtime shows as many as
 * the room holds), the fan-coil unit set through the south wall with its heater grille and
 * chilled-water inlet on the aisle face, the room HMI and a personnel door in the south wall. Slots are numbered from the exit (east
 * end of the south row) back, so slot 0 holds the oldest rack. Hooks: `data-rackslot`, `data-cfan`,
 * `data-heater`, `data-roomdoor`, and the room's own `data-rack-fam` tag on the oldest rack.
 */
import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { castersSvg, hcyl, tagSvg } from "./patch-parts";

export interface RoomSpec {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly cols: number;
  readonly rows: number;
  readonly door: readonly [number, number];
  /** Centre x of the fan-coil unit set through the south wall, in a stretch no rack crosses. */
  readonly unit: number;
}

export const RACK_W = 13;
export const RACK_D = 24;
const RACK_H = 30;
const UNIT_W = 34;
const UNIT_D = 14;
/** Low enough that the racks behind the unit show above it. */
const UNIT_H = 18;
/** Clear floor between the fan-coil unit and the front rack row. */
const FRONT_AISLE = 26;
/**
 * How far west of the fan-coil the rack-free stretch sits, so that in the 55° view the front rack row,
 * standing north of the unit and so drawn further right, clears it: the aisle depth times tan 35°.
 */
const VIEW_SHIFT = (FRONT_AISLE - UNIT_D / 2) * Math.tan((35 * Math.PI) / 180);

/** The fan-coil unit's span along the south wall, which the wall leaves open for it. */
export const unitSpan = (s: RoomSpec): readonly [number, number] => [
  s.unit - UNIT_W / 2,
  s.unit + UNIT_W / 2,
];
/** The fan-coil's chilled-water inlet, low on its aisle face. */
export const unitInlet = (s: RoomSpec): Vec3 => [s.unit - 10, s.y1 + UNIT_D / 2 + 4, 4];

/** Slot centres, oldest first: east to west along the south row, then each row behind it. */
function rackSlots(s: RoomSpec): Vec3[] {
  const [xl, xr] = [s.x0 + 8, s.x1 - 8];
  const [g0, g1] = [s.unit - UNIT_W / 2 - VIEW_SHIFT, s.unit + UNIT_W / 2 - VIEW_SHIFT];
  const k = Math.round((s.cols * (g0 - xl)) / (g0 - xl + xr - g1));
  const xs = Array.from({ length: s.cols }, (_, c) =>
    c < k ? xl + ((g0 - xl) / k) * (c + 0.5) : g1 + ((xr - g1) / (s.cols - k)) * (c - k + 0.5),
  );
  const top = s.y0 + 30;
  const gy = (s.y1 - FRONT_AISLE - top) / s.rows;
  const out: Vec3[] = [];
  for (let r = s.rows - 1; r >= 0; r--)
    for (let c = s.cols - 1; c >= 0; c--) out.push([xs[c] ?? 0, top + gy * (r + 0.5), 2]);
  return out;
}

export const roomPlan = (s: RoomSpec): Plan => ({
  x: s.x0 + 2,
  y: s.y0 + 2,
  w: s.x1 - s.x0 - 4,
  d: s.y1 - s.y0 - 2,
  r: 1,
});

/** Roll levels of a rack: five, each holding two rolls across its width. */
export const ROLL_LEVELS = [8, 13, 18, 23, 28] as const;

/**
 * The rails a rack's rolls sit on at every level, one per side under the roll ends: the far (west)
 * side is drawn before the rolls, the near (east) side after them.
 */
export function rollRails(K: Kit, base: Plan, side: "far" | "near"): string {
  const x = side === "far" ? base.x + 0.2 : base.x + base.w - 1.6;
  return ROLL_LEVELS.map((z) =>
    K.slab({ x, y: base.y + 1, w: 1.4, d: base.d - 2, r: 0 }, z - 2.9, 0.9, { tone: "mid" }, 2, 0),
  ).join("");
}

/** One rack of ten rolls at the origin, standing on casters. */
export function rackSvg(K: Kit): string {
  const base: Plan = { x: -RACK_W / 2, y: -RACK_D / 2, w: RACK_W, d: RACK_D, r: 0.6 };
  const out = [castersSvg(K, base), K.slab(base, 2.4, 1.6, { tone: "mid" }, 2, 0.2)];
  for (const [x, y] of K.byDepth(K.k.corners(base, 0.8)))
    out.push(
      K.slab(
        { x: x - 0.7, y: y - 0.7, w: 1.4, d: 1.4, r: 0.2 },
        4,
        RACK_H - 4,
        { tone: "mid" },
        2,
        0,
      ),
    );
  out.push(rollRails(K, base, "far"));
  for (const z of ROLL_LEVELS) {
    for (const y of [-RACK_D / 4, RACK_D / 4])
      out.push(
        hcyl(K, "x", [-RACK_W / 2 + 1, y, z], 2.3, RACK_W - 2, {
          tone: "hi",
          className: "pf-film",
        }),
      );
  }
  out.push(rollRails(K, base, "near"));
  out.push(
    K.slab({ ...base, x: base.x - 0.4, w: base.w + 0.8 }, RACK_H, 1, { tone: "mid" }, 2, 0.2),
  );
  out.push(tagSvg(K, { x: -RACK_W / 2, y: -1, w: RACK_W, d: 2, r: 0.3 }, RACK_H + 1));
  return out.join("");
}

export function curingRoomSvg(K: Kit, id: string, s: RoomSpec, rack: string): string {
  const { slab, cyl, L, k, P, at } = K;
  const out: string[] = [];
  const panel = s.x0 + 18;
  out.push(
    slab({ x: panel - 10, y: s.y0 + 2, w: 20, d: 2, r: 0.4 }, 14, 16, { tone: "mid" }, 2, 0.2),
  );
  out.push(K.hmi(id, s.y0 + 4, panel - 9, panel + 9, 15, 29));
  const slots = rackSlots(s);
  const order = slots
    .map((p, i) => ({ p, i }))
    .sort((a, b) => k.depthOf(a.p, P) - k.depthOf(b.p, P));
  for (const { p, i } of order) {
    const [sx, sy] = at(p);
    const [ox, oy] = at([0, 0, 0]);
    out.push(
      `<g class="pf-rack" data-rackslot="${i}" transform="translate(${(sx - ox).toFixed(2)} ${(sy - oy).toFixed(2)})">${rack}</g>`,
    );
  }
  const cx = s.unit;
  const unit: Plan = { x: cx - UNIT_W / 2, y: s.y1 - UNIT_D / 2, w: UNIT_W, d: UNIT_D, r: 1 };
  out.push(slab(unit, 0, UNIT_H, { tone: "mid", className: "cr-white" }, 2, 0.4));
  const grille: string[] = [];
  for (let x = unit.x + 4; x < unit.x + UNIT_W - 4; x += 2.4) grille.push(`M${x} -9V-15`);
  out.push(
    `<g transform="${K.front(unit.y + unit.d)}"><path class="pf-heater" data-heater="" d="M${unit.x + 3} -8H${unit.x + UNIT_W - 3}V-16H${unit.x + 3}Z"/>${L(grille.join(""), { tone: "lo" })}</g>`,
  );
  const [ix, iy, iz] = unitInlet(s);
  out.push(
    hcyl(K, "y", [ix, unit.y + unit.d - 1, iz], 1.8, iy - unit.y - unit.d + 1, { tone: "mid" }),
    hcyl(K, "y", [ix, iy - 1, iz], 3, 1, { tone: "mid" }),
  );
  for (const fx of [cx - 8.5, cx + 8.5]) {
    out.push(cyl(fx, unit.y + 7, 6, UNIT_H, 2, { tone: "mid" }, 32));
    out.push(L(k.ring(fx, unit.y + 7, 5.1, UNIT_H + 2, P, 32), { tone: "lo" }));
    out.push(
      `<path class="iso-line" data-tone="mid" data-cfan="${fx},${unit.y + 7},${UNIT_H + 2},5" d=""/>`,
    );
  }
  out.push(K.andon(id, unit.x + UNIT_W - 2, unit.y + 2, UNIT_H));
  out.push(K.dial(`${id}:t`, unit.x + 2.5, unit.y + 2.5, UNIT_H, 2.4));
  const [d0, d1] = s.door;
  out.push(`<path class="pf-door" data-roomdoor="${d0},${s.y1},${d1 - d0}" d=""/>`);
  return out.join("");
}
