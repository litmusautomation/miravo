import { useMemo } from "react";
import { type PipeDepth, type PipeLayout, type Pipes, pipesSvg } from "../geometry/pipes";
import { useFloorKit } from "./markup";

function usePipes(layout: PipeLayout, depth: PipeDepth): Pipes {
  const K = useFloorKit();
  return useMemo(() => pipesSvg(K, layout, depth), [K, layout, depth]);
}

export { usePipes };
