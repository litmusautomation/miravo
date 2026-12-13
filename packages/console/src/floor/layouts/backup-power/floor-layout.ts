import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { BackupIds } from "./assets";
import { BackupScene } from "./backup-scene";
import { composeBackup } from "./composition";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const backupLayout: FloorLayout<BackupIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Backup Power facility: along the back, the fuel yard with its bulk tank in a bund and the day tank, three diesel gen sets side by side with their exhaust stacks and radiators, the electrical lineup and the data hall they back up; along the front, the start-air compressor and receiver, two chillers and two chilled-water pumps whose loop runs to the hall. Pipes carry fuel, start air and chilled water between them. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: BackupScene,
  compose: composeBackup,
};

export { backupLayout };
