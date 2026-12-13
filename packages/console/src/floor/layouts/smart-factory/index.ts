import { pipesSvg } from "../../geometry/pipes";
import { washFlows } from "../../geometry/wash";
import { kitFor } from "../../kit/kit";
import { defineFloor, type FloorLayout } from "../layout";
import { resolveSmartFactoryIds, type SmartFactoryIds, smartFactoryThings } from "./assets";
import { composeSmartFactory } from "./composition";
import { BENCH, HEIGHT, P, PIPE_LAYOUT, WIDTH } from "./scene";
import { SmartFactoryScene } from "./smart-factory-scene";

const kit = kitFor(P);
const pipes = pipesSvg(kit, PIPE_LAYOUT, BENCH.y);

const smartFactoryLayout: FloorLayout<SmartFactoryIds> = {
  width: WIDTH,
  height: HEIGHT,
  label:
    "Isometric model of the Smart Factory: a machining line of CNC, wash conveyor, hydraulic press and inspection and marking cell with buffers between them, and a utilities plinth behind with a chiller, an air compressor, a receiver and a centrifugal pump, joined to the line by a coolant loop and an air line. Every moving part follows live values from the running engine.",
  kit,
  flows: [...pipes.flows, ...washFlows(kit)],
  joints: pipes.joints,
  Scene: SmartFactoryScene,
  compose: composeSmartFactory,
};

const smartFactoryFloor = defineFloor<SmartFactoryIds>({
  layout: smartFactoryLayout,
  resolve: resolveSmartFactoryIds,
  things: smartFactoryThings,
  caption: "production · utilities",
  mismatch:
    "This floor expects the Smart Factory line (CNC, washer, press, inspection) and its utilities.",
  statusBasis: "run_command",
});

export { smartFactoryFloor };
