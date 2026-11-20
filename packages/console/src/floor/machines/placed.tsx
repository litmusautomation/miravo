import { type ReactNode, useMemo } from "react";
import { placeMachine } from "../geometry/place";
import type { Kit } from "../kit/kit";
import type { Vec3 } from "../kit/types";
import { Markup, useFloorKit } from "./markup";

const centre = (c: readonly [number, number]): Vec3 => [c[0], c[1], 0];

function Placed({
  from = [0, 0, 0],
  to,
  scale = 1,
  children,
}: {
  readonly from?: Vec3;
  readonly to: Vec3;
  readonly scale?: number;
  readonly children: ReactNode;
}) {
  const { P } = useFloorKit();
  return <g transform={placeMachine(P, from, to, scale)}>{children}</g>;
}

function Scenery({
  build,
  intro,
}: {
  readonly build: (K: Kit) => string;
  readonly intro?: number;
}) {
  const K = useFloorKit();
  const html = useMemo(() => build(K), [K, build]);
  return <Markup html={html} intro={intro} />;
}

export { centre, Placed, Scenery };
