import { useMemo } from "react";
import { robotBaseSvg } from "../geometry/robot-base";
import { haloOf } from "../kit/iso";
import { Markup, useFloorKit } from "./markup";

interface RobotBaseProps {
  readonly id: string;
  readonly base: readonly [number, number];
  readonly intro: number;
}

function RobotBase({ id, base, intro }: RobotBaseProps) {
  const K = useFloorKit();
  const [x, y] = base;
  const html = useMemo(
    () =>
      `<path class="sf-alarm" data-alarm="${id}" d="${haloOf({ x: x - 14, y: y - 14, w: 28, d: 28, r: 8 }, 0, 1, K.P)}"/>${robotBaseSvg(K, x, y, id)}`,
    [K, x, y, id],
  );
  return <Markup html={html} asset={id} intro={intro} />;
}

function RobotArm({
  id,
  robot,
  intro,
}: {
  readonly id: string;
  readonly robot: string;
  readonly intro?: number;
}) {
  return (
    <>
      <g data-robot={robot} data-asset={id} data-intro={intro} className="sf-robot" />
      <g data-fx-slot={id} />
    </>
  );
}

export { RobotArm, RobotBase };
