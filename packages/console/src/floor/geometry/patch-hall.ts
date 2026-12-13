/**
 * The Kestrel production hall: a Grade D floor under a full-height back (north) and west wall, cut
 * low on the camera's side. Zones are split by low partitions; the two curing rooms have their own
 * floor, with an entry door at the west end of their south wall and an exit door at the east end.
 * Door gaps are `[from, to]` along the wall.
 */
import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";
import { wallSvg } from "./plant";

export interface HallRoom {
  readonly x0: number;
  readonly x1: number;
  /** Gaps in the south wall: rack entry, personnel door, rack exit. */
  readonly doors: readonly (readonly [number, number])[];
}

export interface HallSpec {
  readonly hall: Plan;
  readonly wallH: number;
  readonly zones: readonly number[];
  readonly rooms: readonly HallRoom[];
  readonly roomY: readonly [y0: number, y1: number];
  readonly dock: readonly [y0: number, y1: number];
  /** Where the partitions between the other zones end, coming south from the back wall. */
  readonly partitionTo: number;
  /** Staging bays marked on the floor, where trolleys wait. */
  readonly bays: readonly Plan[];
}

const T = 4;
const PARTITION_H = 12;
const FRONT_H = 9;

function run(
  K: Kit,
  along: "x" | "y",
  at: number,
  from: number,
  to: number,
  h: number,
  gaps: readonly (readonly [number, number])[] = [],
): string {
  const out: string[] = [];
  let a = from;
  for (const [g0, g1] of [...gaps].sort((p, q) => p[0] - q[0])) {
    if (g0 > a) out.push(piece(K, along, at, a, g0, h));
    a = Math.max(a, g1);
  }
  if (to > a) out.push(piece(K, along, at, a, to, h));
  return out.join("");
}

function piece(K: Kit, along: "x" | "y", at: number, a: number, b: number, h: number): string {
  const plan: Plan =
    along === "x"
      ? { x: a, y: at, w: b - a, d: T, r: 0.4 }
      : { x: at, y: a, w: T, d: b - a, r: 0.4 };
  return (
    K.slab(plan, 0, h, { tone: "mid" }, 2, 0.3) +
    K.slab(
      { x: plan.x - 0.4, y: plan.y - 0.4, w: plan.w + 0.8, d: plan.d + 0.8, r: 0.3 },
      h,
      1,
      { tone: "mid" },
      2,
      0.2,
    )
  );
}

/** Floor and the walls behind everything: the hall's north and west walls, then the partitions. */
export function hallBackSvg(K: Kit, s: HallSpec): string {
  const { k, P, L, slab } = K;
  const { hall, wallH } = s;
  const out = [slab(hall, 0, 1.2, { tone: "lo", crease: "none" }, 3, 0.2)];
  out.push(`<g class="pf-clean">${slab(k.insetPlan(hall, 6), 1.2, 0.4, { tone: "lo" }, 3, 0)}</g>`);
  for (const { x0, x1 } of s.rooms)
    out.push(
      `<g class="pf-room">${slab({ x: x0 + 3, y: s.roomY[0] + 3, w: x1 - x0 - 6, d: s.roomY[1] - s.roomY[0] - 3, r: 1 }, 1.6, 0.4, { tone: "lo" }, 2, 0)}</g>`,
    );
  out.push(L(k.planOutline(k.insetPlan(hall, 10), 2, P, 3), { tone: "faint", dashed: true }));
  for (const bay of s.bays)
    out.push(
      slab(bay, 1.6, 0.2, { tone: "lo" }, 2, 0),
      L(k.planOutline(bay, 1.8, P, 3), { tone: "mid", dashed: true }),
    );
  out.push(
    wallSvg(K, { x: hall.x, y: hall.y - T, w: hall.w, d: T, r: 0 }, wallH, "south"),
    wallSvg(K, { x: hall.x - T, y: hall.y - T, w: T, d: hall.d + T, r: 0 }, wallH, "east"),
  );
  const roomEdges = new Set(s.rooms.flatMap((r) => [r.x0, r.x1]));
  for (const x of s.zones.slice(1, -1))
    out.push(
      run(K, "y", x - T / 2, hall.y, roomEdges.has(x) ? s.roomY[1] : s.partitionTo, PARTITION_H),
    );
  return out.join("");
}

/** One curing room's south wall, with its entry and exit doors. */
export function roomFrontSvg(K: Kit, s: HallSpec, room: number): string {
  const r = s.rooms[room];
  return r ? run(K, "x", s.roomY[1], r.x0, r.x1, PARTITION_H, r.doors) : "";
}

/** The hall's low front (south) and east walls, the east wall open at the dock door. */
export function hallFrontSvg(K: Kit, s: HallSpec): string {
  const { hall } = s;
  const out: string[] = [];
  const east = hall.x + hall.w;
  out.push(run(K, "y", east, hall.y, hall.y + hall.d, FRONT_H, [s.dock]));
  out.push(run(K, "x", hall.y + hall.d, hall.x, east + T, FRONT_H));
  return out.join("");
}
