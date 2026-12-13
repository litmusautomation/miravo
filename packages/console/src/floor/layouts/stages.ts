import type { PipeDepth } from "../geometry/pipes";
import { depthOf } from "../kit/iso";
import type { Projection, Vec3 } from "../kit/types";

export interface Stage {
  readonly key: string;
  readonly at: readonly [number, number];
  readonly h: number;
  /**
   * Paint band: every stage of a lower band draws before any of a higher one, whatever their depth.
   * Use it where a long wall separates two regions, so the wall sits between them in paint order.
   */
  readonly band?: number;
}

/**
 * Back-to-front stage order and the pipe layering that slots pipes between stages. `bandOf` gives a
 * pipe point's band, matching the stages' `band`.
 */
export function stageOrder(
  stages: readonly Stage[],
  P: Projection,
  bandOf: (p: Vec3) => number = () => 0,
) {
  const floorDepth = (at: readonly [number, number]): number => depthOf([at[0], at[1], 0], P);
  const order = [...stages].sort(
    (a, b) => (a.band ?? 0) - (b.band ?? 0) || floorDepth(a.at) - floorDepth(b.at),
  );
  const depth = {
    layer: (p: Vec3) => {
      const [x, y, z] = p;
      const band = bandOf(p);
      const front = order.findIndex((s) => {
        const sb = s.band ?? 0;
        if (sb !== band) return sb > band;
        return floorDepth(s.at) > depthOf([x, y, z > s.h ? Math.max(0, z - 12) : 0], P);
      });
      return front < 0 ? order.length : front;
    },
    glide: () => true,
  } satisfies PipeDepth;
  return { order, slotDepths: order.map((s) => floorDepth(s.at)), depth };
}
