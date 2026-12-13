import { pipesSvg } from "../../geometry/pipes";
import { kitFor } from "../../kit/kit";
import type { FloorLayout } from "../layout";
import type { BuildingIds } from "./assets";
import { BuildingScene } from "./building-scene";
import { composeBuilding } from "./composition";
import { PIPE_LAYOUT } from "./routes";
import { HEIGHT, P, PIPE_DEPTH, WIDTH } from "./scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, PIPE_DEPTH);

const buildingLayout: FloorLayout<BuildingIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Commercial Building: a three-storey office tower with a rooftop unit on each roof curb whose supply and return ducts drop through a chase to that storey's ceiling diffusers, and a loop of radiators along the back wall; behind it the mechanical room with the chiller, the chilled-water pump and two air handlers with their fan motors; beside it the boiler with its flue stack and heating pump, the transformer and the diesel generator with its isolated test feeder. A rooftop weather station, building controls and six utility meters track conditions and consumption. Pipes and ducts carry chilled water, hot water and air between them. Every moving part follows live values from the running engine.",
  kit,
  flows: pipes.flows,
  joints: pipes.joints,
  Scene: BuildingScene,
  compose: composeBuilding,
};

export { buildingLayout };
