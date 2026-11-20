import { useCallback } from "react";
import { washSvg } from "../geometry/wash";
import type { Kit } from "../kit/kit";
import { AssetMarkup, type MachineProps } from "./markup";

function WashConveyor({ robot, ...props }: MachineProps & { readonly robot: string }) {
  const draw = useCallback((K: Kit, id: string) => washSvg(K, id, robot), [robot]);
  return <AssetMarkup {...props} draw={draw} />;
}

export { WashConveyor };
