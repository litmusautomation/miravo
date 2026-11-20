import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { HeatingIds } from "./assets";
import { composeHeating } from "./composition";
import { HeatingScene } from "./heating-scene";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const heatingLayout: FloorLayout<HeatingIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the District Heating network: the heat plant with three gas boilers, the thermal accumulator and two primary pumps; the network pump house with two trunk pumps; and four customers (a hospital, a university, a residential block and an office park), each with its substation, joined by the supply and return trunk main. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: HeatingScene,
  compose: composeHeating,
};

export { heatingLayout };
