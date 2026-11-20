import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { WaterIds } from "./assets";
import { composeWater } from "./composition";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";
import { WaterScene } from "./water-scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const waterLayout: FloorLayout<WaterIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Water Treatment Plant: three areas on their own plinths. Intake has a channel, two raw water pumps and the raw tank; treatment has an aeration basin with its blower, a flash-mix basin with a coagulant dosing pump and a motor-driven mixer, and a clarifier with its sludge pump and sump; distribution has the clear well and two distribution pumps feeding the outfall. Pipes carry water, air, coagulant and sludge between them. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: WaterScene,
  compose: composeWater,
};

export { waterLayout };
