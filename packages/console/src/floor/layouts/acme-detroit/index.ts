import { createElement } from "react";
import { AreasPanel } from "../../ui/areas-panel";
import { defineFloor } from "../layout";
import { type DetroitIds, detroitThings, resolveDetroit } from "./assets";
import { composeDetroit } from "./composition";
import { DetroitScene } from "./detroit-scene";
import { DetroitPresenter } from "./presenter";
import { height, kit, pipes, width } from "./scene";
import { detroitKpis } from "./status";

export const detroitFloor = defineFloor<DetroitIds>({
  layout: {
    width,
    height,
    kit,
    label:
      "Detroit Line 1, from rough and finish machining through transfer, press fit, inspection and packing. Behind the line, the chiller and drive-controlled pump serve both CNCs. Shop air feeds the press and both arms. The standby generator sits to the right.",
    flows: pipes.flows,
    joints: pipes.joints,
    Scene: DetroitScene,
    compose: composeDetroit,
  },
  resolve: resolveDetroit,
  things: detroitThings,
  caption: "Line 1 · machining and assembly",
  mismatch:
    "Load the AcmePrecision Detroit example with its six stations in flow order and five utility assets.",
  Overview: (props) => createElement(AreasPanel, { ...props, summarize: detroitKpis }),
  tab: "Plant",
  Presenter: DetroitPresenter,
});
