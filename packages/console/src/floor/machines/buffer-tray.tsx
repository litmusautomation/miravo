import { useMemo } from "react";
import { Markup, useFloorKit } from "./markup";

function BufferTray({
  name,
  at,
  capacity,
  intro,
}: {
  readonly name: string;
  readonly at: readonly [number, number];
  readonly capacity: number;
  readonly intro: number;
}) {
  const K = useFloorKit();
  const [x, y] = at;
  const html = useMemo(() => K.buffer(name, x, y, capacity), [K, name, x, y, capacity]);
  return <Markup html={html} intro={intro} />;
}

export { BufferTray };
