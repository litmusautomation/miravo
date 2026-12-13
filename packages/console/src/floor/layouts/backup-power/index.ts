import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { type BackupIds, backupThings, resolveBackupIds } from "./assets";
import { backupLayout } from "./floor-layout";

const backupFloor = defineFloor<BackupIds>({
  layout: backupLayout,
  resolve: resolveBackupIds,
  things: backupThings,
  caption: "generation · fuel · cooling",
  mismatch:
    "This floor expects the Backup Power facility: automatic switchgear, three diesel gensets, the bulk and day fuel tanks, two chillers with two chilled-water pumps, the start-air compressor and receiver, and the hall ventilation motor, by area and line.",
  statusBasis: "availability",
  Overview: AreasPanel,
  tab: "Plant",
});

export { backupFloor };
