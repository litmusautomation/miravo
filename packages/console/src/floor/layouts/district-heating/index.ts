import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { type HeatingIds, heatingThings, resolveHeatingIds } from "./assets";
import { heatingLayout } from "./floor-layout";

const heatingFloor = defineFloor<HeatingIds>({
  layout: heatingLayout,
  resolve: resolveHeatingIds,
  things: heatingThings,
  caption: "heat plant · network · customers",
  mismatch:
    "This floor expects the District Heating network: three boilers, the accumulator and two primary pumps, two network pumps, and the hospital, university, residential and office substations, by area and line.",
  statusBasis: "availability",
  Overview: AreasPanel,
  tab: "Network",
});

export { heatingFloor };
