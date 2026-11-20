import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { resolveWaterIds, type WaterIds, waterThings } from "./assets";
import { waterLayout } from "./floor-layout";

const waterFloor = defineFloor<WaterIds>({
  layout: waterLayout,
  resolve: resolveWaterIds,
  things: waterThings,
  caption: "intake · treatment · distribution",
  mismatch:
    "This floor expects the Water Treatment plant: raw pumps and tank, blower, dosing pump, mixer, clarifier with its sludge pump, clear well and two distribution pumps, by area and line.",
  statusBasis: "availability",
  Overview: AreasPanel,
  tab: "Plant",
});

export { waterFloor };
