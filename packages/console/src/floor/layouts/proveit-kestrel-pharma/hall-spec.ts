import { RACK_D, RACK_W, unitSpan } from "../../geometry/curing";
import type { HallSpec } from "../../geometry/patch-hall";
import type { Plan, Vec3 } from "../../kit/types";
import {
  CART_AT,
  DOORS,
  HALL,
  LOAD_Y,
  QUEUE_A,
  QUEUE_B,
  QUEUE_CUT,
  ROOM_A,
  ROOM_B,
  ROOM_Y0,
  ROOM_Y1,
  WALL_H,
  ZONE_X,
} from "./scene";

const door = (k: string): readonly [number, number] => DOORS[k] ?? [0, 0];

/** The marked floor bay around a row of rack trolleys standing at `pts`. */
const bay = (pts: readonly (readonly [number, number] | Vec3)[]): Plan => {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs) - RACK_W / 2 - 3, Math.min(...ys) - RACK_D / 2 - 3];
  return {
    x: x0,
    y: y0,
    w: Math.max(...xs) + RACK_W / 2 + 3 - x0,
    d: Math.max(...ys) + RACK_D / 2 + 3 - y0,
    r: 1,
  };
};

export const HALL_SPEC: HallSpec = {
  hall: HALL,
  wallH: WALL_H,
  zones: ZONE_X,
  rooms: [
    {
      x0: ROOM_B.x0,
      x1: ROOM_B.x1,
      doors: [door("inB"), unitSpan(ROOM_B), ROOM_B.door, door("outB")],
    },
    {
      x0: ROOM_A.x0,
      x1: ROOM_A.x1,
      doors: [ROOM_A.door, door("inA"), unitSpan(ROOM_A), door("outA")],
    },
  ],
  roomY: [ROOM_Y0, ROOM_Y1],
  dock: [LOAD_Y - 19, LOAD_Y + 19],
  partitionTo: -312,
  bays: [bay(QUEUE_B), bay(QUEUE_A), bay(QUEUE_CUT), bay([CART_AT])],
};
