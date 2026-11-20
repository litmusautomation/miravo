import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { type PharmaIds, pharmaThings, resolvePharmaIds } from "./assets";
import { pharmaLayout } from "./floor-layout";

const pharmaFloor = defineFloor<PharmaIds>({
  layout: pharmaLayout,
  resolve: resolvePharmaIds,
  things: pharmaThings,
  caption: "cleanrooms · air handling · utilities",
  mismatch:
    "This floor expects the Pharma Cleanroom suite: the gowning, Grade D, C and B rooms, two make-up air units, two chillers and two chilled-water pumps, the buffer tank and the clean-steam generator, by area and line.",
  statusBasis: "availability",
  Overview: AreasPanel,
  tab: "Suite",
});

export { pharmaFloor };
