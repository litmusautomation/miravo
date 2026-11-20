import type { PipeDepth } from "../geometry/pipes";
import { depthOf } from "../kit/iso";
import type { Projection, Vec3 } from "../kit/types";

export interface Stage {
  readonly key: string;
  readonly at: readonly [number, number];
  readonly h: number;
}

export function stageOrder(stages: readonly Stage[], P: Projection) {
  const floorDepth = (at: readonly [number, number]): number => depthOf([at[0], at[1], 0], P);
  const order = [...stages].sort((a, b) => floorDepth(a.at) - floorDepth(b.at));
  const depth = {
    layer: ([x, y, z]: Vec3) => {
      const front = order.findIndex(
        (s) => floorDepth(s.at) > depthOf([x, y, z > s.h ? Math.max(0, z - 12) : 0], P),
      );
      return front < 0 ? order.length : front;
    },
    glide: () => true,
  } satisfies PipeDepth;
  return { order, slotDepths: order.map((s) => floorDepth(s.at)), depth };
}
