import type { Kit } from "../kit/kit";
import type { Plan, Vec3 } from "../kit/types";
import { faceDial } from "./util-parts";

export type RoomKind = "gowning" | "grade-d" | "grade-c" | "grade-b";

export interface RoomSpec {
  readonly kind: RoomKind;
  readonly x0: number;
  readonly x1: number;
  /** HEPA terminals along the room (x of each). */
  readonly terminals: readonly number[];
  /** Where the room is entered: from the corridor through the front glazing, or from the room west of it. */
  readonly entry: "south" | "west";
}

/** Rooms run from the back wall (y 0) to the corridor glazing; the corridor runs in front. */
export const ROOM_D = 120;
export const CORRIDOR_D = 30;
const WALL_H = 44;
export const TERMINAL_Y = 30;
export const TERMINAL_Z = 36;
export const TERMINAL_TOP = TERMINAL_Z + 3;
const DOOR_Y: readonly [number, number] = [84, 108];
const FRONT_DOOR: readonly [number, number] = [12, 36];
const DOOR_H = 36;

const RAIL = 3;

function glass(K: Kit, corners: readonly Vec3[]): string {
  return `<path class="cr-glass" d="${K.k.pathOf(
    corners.map((p) => K.at(p)),
    true,
  )}"/>`;
}

function partitionX(
  K: Kit,
  x: number,
  y0: number,
  y1: number,
  gap?: readonly [number, number],
): string {
  const { slab } = K;
  const out = [slab({ x: x - 1, y: y0, w: 2, d: y1 - y0, r: 0.3 }, 0, RAIL, { tone: "mid" }, 2, 0)];
  const spans = gap
    ? [
        [y0, gap[0]],
        [gap[1], y1],
      ]
    : [[y0, y1]];
  for (const [a = 0, b = 0] of spans)
    out.push(
      glass(K, [
        [x, a, RAIL],
        [x, b, RAIL],
        [x, b, WALL_H - RAIL],
        [x, a, WALL_H - RAIL],
      ]),
    );
  const posts = new Set([
    y0,
    y1,
    ...(gap ?? []),
    ...spans.flatMap(([a = 0, b = 0]) => (b - a > 60 ? [(a + b) / 2] : [])),
  ]);
  for (const y of posts)
    out.push(
      slab({ x: x - 1.3, y: y - 1.3, w: 2.6, d: 2.6, r: 0.3 }, 0, WALL_H, { tone: "mid" }, 2, 0),
    );
  out.push(
    slab(
      { x: x - 1.1, y: y0, w: 2.2, d: y1 - y0, r: 0.3 },
      WALL_H - RAIL,
      RAIL,
      { tone: "mid" },
      2,
      0,
    ),
  );
  if (gap)
    out.push(
      slab(
        { x: x - 1.1, y: gap[0], w: 2.2, d: gap[1] - gap[0], r: 0.3 },
        DOOR_H,
        WALL_H - RAIL - DOOR_H,
        { tone: "mid" },
        2,
        0,
      ),
    );
  return out.join("");
}

function partitionY(
  K: Kit,
  y: number,
  x0: number,
  x1: number,
  gaps: readonly (readonly [number, number])[],
): string {
  const { slab } = K;
  const out = [slab({ x: x0, y: y - 1, w: x1 - x0, d: 2, r: 0.3 }, 0, RAIL, { tone: "mid" }, 2, 0)];
  const cuts = [x0, ...gaps.flat(), x1];
  for (let i = 0; i < cuts.length; i += 2) {
    const a = cuts[i] ?? 0;
    const b = cuts[i + 1] ?? 0;
    out.push(
      glass(K, [
        [a, y, RAIL],
        [b, y, RAIL],
        [b, y, WALL_H - RAIL],
        [a, y, WALL_H - RAIL],
      ]),
    );
    const n = Math.max(1, Math.round((b - a) / 40));
    for (let j = 0; j <= n; j++) {
      const px = a + ((b - a) * j) / n;
      out.push(
        slab({ x: px - 1.3, y: y - 1.3, w: 2.6, d: 2.6, r: 0.3 }, 0, WALL_H, { tone: "mid" }, 2, 0),
      );
    }
  }
  out.push(
    slab(
      { x: x0, y: y - 1.1, w: x1 - x0, d: 2.2, r: 0.3 },
      WALL_H - RAIL,
      RAIL,
      { tone: "mid" },
      2,
      0,
    ),
  );
  for (const [a, b] of gaps)
    out.push(
      slab(
        { x: a, y: y - 1.1, w: b - a, d: 2.2, r: 0.3 },
        DOOR_H,
        WALL_H - RAIL - DOOR_H,
        { tone: "mid" },
        2,
        0,
      ),
    );
  return out.join("");
}

function operator(K: Kit, x: number, y: number): string {
  const { cyl, slab } = K;
  return (
    `<g class="cr-staff cr-white" data-staff="" style="opacity:0">` +
    cyl(x - 1.6, y, 1.3, 0, 10, { tone: "hi", crease: "none" }, 12) +
    cyl(x + 1.6, y, 1.3, 0, 10, { tone: "hi", crease: "none" }, 12) +
    cyl(x, y, 3.4, 9, 10, { tone: "hi" }, 20) +
    cyl(x, y, 2.3, 19, 4.6, { tone: "hi" }, 16) +
    slab({ x: x - 1.6, y: y + 1.6, w: 3.2, d: 0.8, r: 0.3 }, 21, 1.4, { tone: "lo" }, 1, 0) +
    `</g>`
  );
}

function props(K: Kit, room: RoomSpec): string {
  const { slab, cyl, D, P } = K;
  const { x0, x1 } = room;
  const legs = (x: number, y: number, w: number, d: number, z: number) =>
    [x + 1.5, x + w - 1.5]
      .flatMap((lx) =>
        [y + 1.5, y + d - 1.5].map((ly) =>
          cyl(lx, ly, 0.8, 0, z, { tone: "mid", crease: "none" }, 8),
        ),
      )
      .join("");
  const white = (svg: string) => `<g class="cr-white">${svg}</g>`;
  const bench = (x: number, y: number, w: number, d: number) =>
    legs(x, y, w, d, 16) + white(slab({ x, y, w, d, r: 0.6 }, 16, 1.6, { tone: "hi" }, 2, 0.2));
  switch (room.kind) {
    case "gowning":
      return (
        slab({ x: x0 + 2, y: 8, w: 9, d: 56, r: 0.4 }, 0, 34, { tone: "mid" }, 2, 0.2) +
        bench(x0 + 16, 58, x1 - x0 - 20, 5) +
        white(
          slab({ x: x0 + 19, y: 0, w: 30, d: 2.4, r: 0.3 }, 33, 1.2, { tone: "hi" }, 1, 0) +
            [x0 + 22, x0 + 32, x0 + 42]
              .map((gx) =>
                slab({ x: gx, y: 1, w: 6, d: 1.6, r: 0.4 }, 14, 18, { tone: "hi" }, 1, 0),
              )
              .join(""),
        )
      );
    case "grade-d": {
      const wx = x0 + 16;
      const [tx, ty, tw, td] = [x0 + 60, 50, 22, 12];
      const post = (px: number, py: number, z0: number, h: number, rr = 1) =>
        cyl(px, py, rr, z0, h, { tone: "hi", crease: "none" }, 10);
      const corners = [tx + 1.5, tx + tw - 1.5].flatMap((px) =>
        [ty + 1.5, ty + td - 1.5].map((py) => [px, py] as const),
      );
      const trolley =
        corners
          .map(([px, py]) => cyl(px, py, 1.5, 0, 2, { tone: "lo", crease: "none" }, 10))
          .join("") +
        white(
          corners.map(([px, py]) => post(px, py, 2, 21)).join("") +
            [7, 14.5, 22]
              .map((z) =>
                slab({ x: tx, y: ty, w: tw, d: td, r: 0.4 }, z, 0.8, { tone: "hi" }, 1, 0),
              )
              .join("") +
            [tx + 1.5, tx + tw - 1.5].map((px) => post(px, ty + td - 1.5, 22.8, 9, 0.7)).join("") +
            slab(
              { x: tx, y: ty + td - 2.2, w: tw, d: 1.4, r: 0.3 },
              31.2,
              1.2,
              { tone: "hi" },
              1,
              0,
            ) +
            slab({ x: tx + 4, y: ty + 3, w: 12, d: 6, r: 0.8 }, 22.8, 4, { tone: "mid" }, 1, 0.2),
        );
      return (
        slab({ x: wx, y: 2, w: 34, d: 26, r: 1 }, 0, 38, { tone: "mid" }, 2, 0.4) +
        `<g transform="${K.front(28)}"><path class="cr-window" d="M${wx + 5} ${-30}H${wx + 29}V${-12}H${wx + 5}Z"/></g>` +
        trolley +
        bench(x1 - 46, 18, 40, 12)
      );
    }
    case "grade-c": {
      const vx = x0 + 34;
      const vy = 52;
      return (
        [0, 1, 2]
          .map((i) =>
            cyl(
              vx + Math.cos(i * 2.1) * 9,
              vy + Math.sin(i * 2.1) * 9,
              0.9,
              0,
              10,
              { tone: "mid", crease: "none" },
              8,
            ),
          )
          .join("") +
        white(
          cyl(vx, vy, 12, 8, 4, { tone: "hi" }, 36) +
            cyl(vx, vy, 13, 12, 14, { tone: "hi" }, 40) +
            cyl(vx, vy, 11, 26, 3, { tone: "hi" }, 36),
        ) +
        cyl(vx, vy, 3, 29, 3, { tone: "mid" }, 16) +
        bench(x1 - 50, 20, 42, 12)
      );
    }
    case "grade-b": {
      const bx = x0 + 12;
      const bw = x1 - x0 - 24;
      const ports: Vec3[] = [0.25, 0.5, 0.75].flatMap((f) => [
        [bx + bw * f - 4, 64, 27] as Vec3,
        [bx + bw * f + 4, 64, 27] as Vec3,
      ]);
      return (
        slab({ x: bx, y: 40, w: bw, d: 24, r: 1 }, 0, 18, { tone: "mid" }, 2, 0.4) +
        white(slab({ x: bx + 4, y: 46, w: bw - 8, d: 8, r: 0.4 }, 18, 2, { tone: "hi" }, 1, 0)) +
        D(
          Array.from({ length: Math.floor((bw - 12) / 4) }, (_, i) =>
            K.at([bx + 6 + i * 4, 50, 21]),
          ),
          { size: 0.7 },
        ) +
        glass(K, [
          [bx, 64, 18],
          [bx + bw, 64, 18],
          [bx + bw, 64, 38],
          [bx, 64, 38],
        ]) +
        glass(K, [
          [bx + bw, 40, 18],
          [bx + bw, 64, 18],
          [bx + bw, 64, 38],
          [bx + bw, 40, 38],
        ]) +
        slab({ x: bx, y: 40, w: bw, d: 24, r: 1 }, 38, 1.6, { tone: "mid" }, 2, 0.2) +
        ports
          .map(
            (p) =>
              `<circle class="cr-port" cx="${K.at(p)[0].toFixed(2)}" cy="${K.at(p)[1].toFixed(2)}" r="${(1.6 * P.scale).toFixed(2)}"/>`,
          )
          .join("")
      );
    }
    default: {
      const never: never = room.kind;
      return never;
    }
  }
}

const STANDS: Record<RoomKind, readonly [number, number]> = {
  gowning: [0.6, 80],
  "grade-d": [0.3, 76],
  "grade-c": [0.6, 70],
  "grade-b": [0.5, 74],
};

/**
 * One room, as its zone's group: floor, back wall and what is mounted on it, supply drops and
 * terminals (`data-air` where the airflow streams), what is done in it, the operator (`data-staff`),
 * the door it is entered by (`data-door` hinge, closed and open directions, width, height) with its
 * lamp (`data-door-lamp`), the particle monitor (`data-pm`), and its east partition unless it is the
 * last room (`east`).
 */
export function roomSvg(K: Kit, id: string, room: RoomSpec, west: boolean, east: boolean): string {
  const { k, P, S, L, slab, at } = K;
  const { x0, x1 } = room;
  const w = x1 - x0;
  const out: string[] = [];
  const seams: string[] = [];
  for (let x = x0 + 20; x < x1; x += 20) seams.push(k.segment([x, 0, 0.6], [x, ROOM_D, 0.6], P));
  out.push(
    S(k.slabOf({ x: x0, y: 0, w, d: ROOM_D, r: 0 }, 0, 0.6, P, 1, 0), {
      tone: "lo",
      inner: L(seams.join(""), { tone: "faint" }),
    }),
  );
  if (west)
    out.push(
      slab({ x: x0 - 4, y: -4, w: 4, d: ROOM_D + 4, r: 0.3 }, 0, WALL_H, { tone: "mid" }, 2, 0),
    );
  out.push(slab({ x: x0, y: -4, w, d: 4, r: 0.3 }, 0, WALL_H, { tone: "mid" }, 2, 0));

  const face = K.front(0);
  const grilles = room.terminals
    .map((tx) => {
      const slats = [4.5, 6, 7.5].map((z) => `M${tx - 7} ${-z}H${tx + 7}`).join("");
      return `<path class="cr-grille" d="M${tx - 8} -9H${tx + 8}V-3H${tx - 8}Z"/><path class="iso-line" data-tone="faint" d="${slats}"/>`;
    })
    .join("");
  out.push(`<g transform="${face}">${grilles}</g>`);
  out.push(faceDial(face, `${id}:dp`, x0 + 10, 30, 3.6));
  out.push(slab({ x: x0 + 17, y: 0, w: 7, d: 2.4, r: 0.4 }, 26, 8, { tone: "mid" }, 1, 0.2));
  const pm = at([x0 + 20.5, 2.4, 31]);
  out.push(
    `<circle class="cr-pm" data-pm="" cx="${pm[0].toFixed(2)}" cy="${pm[1].toFixed(2)}" r="${(0.9 * P.scale).toFixed(2)}"/>`,
  );

  out.push(props(K, room));
  const [fx, fy] = STANDS[room.kind];
  out.push(operator(K, x0 + w * fx, fy));

  for (const tx of room.terminals) {
    out.push(
      `<g class="cr-white">${slab(
        { x: tx - 11, y: TERMINAL_Y - 9, w: 22, d: 18, r: 1 },
        TERMINAL_Z,
        3,
        { tone: "hi" },
        2,
        0.3,
      )}</g>`,
    );
  }
  out.push(
    `<g class="cr-air" data-air="${room.terminals.join(" ")}|${TERMINAL_Y}|${TERMINAL_Z}"></g>`,
  );

  const [hx, hy, cx, cy, ox, oy, len] =
    room.entry === "west"
      ? [x0, DOOR_Y[1], 0, -1, 1, 0, DOOR_Y[1] - DOOR_Y[0]]
      : [x0 + FRONT_DOOR[0], ROOM_D, 1, 0, 0, -1, FRONT_DOOR[1] - FRONT_DOOR[0]];
  out.push(
    `<path class="cr-door" data-door="${hx},${hy},${cx},${cy},${ox},${oy},${len},${DOOR_H}" d=""/>`,
  );
  const lamp = at(
    room.entry === "west"
      ? [x0 + 1.4, DOOR_Y[0] - 3, DOOR_H + 3]
      : [hx + len + 3, ROOM_D - 1.4, DOOR_H + 3],
  );
  out.push(
    `<circle class="cr-lamp" data-door-lamp="" cx="${lamp[0].toFixed(2)}" cy="${lamp[1].toFixed(2)}" r="${(0.8 * P.scale).toFixed(2)}"/>`,
  );

  if (east) out.push(partitionX(K, x1, 0, ROOM_D, DOOR_Y));
  return out.join("");
}

export function suiteFrontSvg(K: Kit, rooms: readonly RoomSpec[]): string {
  const first = rooms[0];
  const last = rooms[rooms.length - 1];
  if (!first || !last) return "";
  const doors = rooms
    .filter((r) => r.entry === "south")
    .map((r) => [r.x0 + FRONT_DOOR[0], r.x0 + FRONT_DOOR[1]] as const);
  return partitionX(K, last.x1, -4, ROOM_D) + partitionY(K, ROOM_D, first.x0 - 4, last.x1, doors);
}

export function mezzanineSvg(K: Kit, plan: Plan, z: number): string {
  const { slab } = K;
  const out: string[] = [];
  const n = Math.max(2, Math.round(plan.w / 90));
  for (let i = 0; i <= n; i++) {
    const x = plan.x + 3 + ((plan.w - 6) * i) / n;
    for (const y of [plan.y + 3, plan.y + plan.d - 3])
      out.push(
        slab({ x: x - 1.6, y: y - 1.6, w: 3.2, d: 3.2, r: 0.3 }, 0, z - 3, { tone: "mid" }, 2, 0),
      );
  }
  out.push(slab(plan, z - 3, 3, { tone: "mid" }, 2, 0.3));
  out.push(
    slab(
      { x: plan.x, y: plan.y + plan.d - 1, w: plan.w, d: 1, r: 0.2 },
      z,
      2,
      { tone: "lo" },
      1,
      0,
    ),
  );
  return out.join("");
}
