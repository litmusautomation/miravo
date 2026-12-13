import { PlantFlowPanel } from "../../ui/plant-flow-panel";
import { defineFloor } from "../layout";
import { type KestrelIds, kestrelThings, resolveKestrelIds } from "./assets";
import { kestrelLayout } from "./floor-layout";

const kestrelFloor = defineFloor<KestrelIds>({
  layout: kestrelLayout,
  resolve: resolveKestrelIds,
  things: kestrelThings,
  caption: "production · curing · utilities",
  mismatch:
    "This floor expects the Kestrel patch plant: the dispensing booth, kettle, two planetary mixers, slot-die coater, curing rooms B and A, die cutter, pouching machine, cartoner, case packer and dock counter, two air compressors and the air system, the process chiller, purified water, the hall air handler, boiler, seven utility meters, environmental monitoring and the weather station, by area and line.",
  statusBasis: "availability",
  Overview: PlantFlowPanel,
  tab: "Plant",
});

export { kestrelFloor };
