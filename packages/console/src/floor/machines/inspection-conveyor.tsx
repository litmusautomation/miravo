import { useCallback } from "react";
import { inspectionSvg } from "../geometry/inspection";
import type { Kit } from "../kit/kit";
import { AssetMarkup, type MachineProps } from "./markup";

function InspectionConveyor({ packer, ...props }: MachineProps & { readonly packer: string }) {
  const draw = useCallback((K: Kit, id: string) => inspectionSvg(K, id, packer), [packer]);
  return <AssetMarkup {...props} draw={draw} />;
}

export { InspectionConveyor };
