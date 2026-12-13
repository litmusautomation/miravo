import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { type BuildingIds, buildingThings, resolveBuildingIds } from "./assets";
import { buildingLayout } from "./floor-layout";

const buildingFloor = defineFloor<BuildingIds>({
  layout: buildingLayout,
  resolve: resolveBuildingIds,
  things: buildingThings,
  caption: "rooftop units · plant · standby power",
  mismatch:
    "This floor expects the Commercial Building: three rooftop units, the chiller with its chilled-water pump, the hot-water boiler with its heating pump, two air handler fan motors, a load-bank generator, building controls, a weather station and six utility meters, by area and line.",
  statusBasis: "availability",
  Overview: AreasPanel,
  tab: "Building",
});

export { buildingFloor };
