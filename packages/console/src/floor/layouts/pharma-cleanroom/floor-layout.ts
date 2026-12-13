import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { PharmaIds } from "./assets";
import { composePharma } from "./composition";
import { PharmaScene } from "./pharma-scene";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const pharmaLayout: FloorLayout<PharmaIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Pharma Cleanroom suite: the gowning room and the Grade D, C and B rooms along a viewing corridor, each with its air handler on the mezzanine above; and the utilities yard with two make-up air units, two chillers and their chilled-water pumps, the buffer tank and the humidification boiler. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: PharmaScene,
  compose: composePharma,
};

export { pharmaLayout };
