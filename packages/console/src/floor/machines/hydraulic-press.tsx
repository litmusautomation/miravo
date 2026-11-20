import { pressSvg } from "../geometry/press";
import { AssetMarkup, type MachineProps } from "./markup";

function HydraulicPress(props: MachineProps) {
  return <AssetMarkup {...props} draw={pressSvg} />;
}

export { HydraulicPress };
