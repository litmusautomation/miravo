import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { KestrelIds } from "./assets";
import { composeKestrel } from "./composition";
import { KestrelScene } from "./kestrel-scene";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const kestrelLayout: FloorLayout<KestrelIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Kestrel hydrogel patch plant. Along the back, the production hall: the dispensing booth, kettle and two planetary mixers in blending; the slot-die coater; curing rooms B and A with their racks of rolls; the die cutter, pouching machine, cartoner and case packer; and the dock with a trailer at its door. Along the front, the utility plant (two air compressors, the air receiver, the process chiller, purified water) and building services (the hall air handler, the boiler and gas meter, the power meter row and environmental monitoring), and the weather mast on the hall roof. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: KestrelScene,
  compose: composeKestrel,
};

export { kestrelLayout };
