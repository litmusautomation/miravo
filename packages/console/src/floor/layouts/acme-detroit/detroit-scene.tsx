import { chillerSvg } from "../../geometry/chiller";
import { GEN_PLAN, gensetSvg } from "../../geometry/genset";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import type { Kit } from "../../kit/kit";
import { AirCompressor } from "../../machines/air-compressor";
import { BufferTray } from "../../machines/buffer-tray";
import { CncPendant, CncSpindle } from "../../machines/cnc-spindle";
import { FeedConveyor } from "../../machines/feed-conveyor";
import { HydraulicPress } from "../../machines/hydraulic-press";
import { InspectionConveyor } from "../../machines/inspection-conveyor";
import { AssetMarkup, Markup } from "../../machines/markup";
import { Placed } from "../../machines/placed";
import { RobotArm, RobotBase } from "../../machines/robot-cell";
import { Bollards, FirePoint, PalletBay, useRobotZone } from "../../machines/shop-props";
import { type DetroitIds, trayCapacities } from "./assets";
import { ground, lineDeck, pack, pipes, pumpAt, pumpScale, transfer } from "./scene";

const spindle = { x: -304, y: -22, w: 74, d: 70, r: 3 };
const drive = { x: -17, y: -11, w: 34, d: 22, r: 1 };
const drawPump = (K: Kit, id: string) => pumpSvg(K, id, "coolant", true);
const drawChiller = (K: Kit, id: string) => chillerSvg(K, id, "side");
function drawDrive(K: Kit, id: string) {
  return (
    K.slab(drive, 0, 4, { tone: "lo" }) +
    K.slab({ x: -15, y: -10, w: 30, d: 20, r: 1 }, 4, 52, { tone: "mid" }) +
    K.faceRule(10, -12, 9, 24, 9) +
    K.hmi(id, 10, -11, 11, 27, 45) +
    K.screws(
      [
        [-12, -7],
        [12, -7],
        [-12, 7],
        [12, 7],
      ],
      56,
    ) +
    K.andon(id, -9, 0, 56)
  );
}

export function DetroitScene({ ids }: { readonly ids: DetroitIds }) {
  const transferZone = useRobotZone(transfer.base);
  const packZone = useRobotZone(pack.base);
  return (
    <>
      <Markup html={ground} data={{ plinth: "" }} />
      <Placed to={[5, -102, 0]}>
        <AssetMarkup
          id={ids.chiller}
          plan={{ x: -248, y: -164, w: 92, d: 58, r: 3 }}
          intro={0}
          draw={drawChiller}
        />
      </Placed>
      <Placed from={[94, -130, 0]} to={pumpAt} scale={pumpScale}>
        <AssetMarkup id={ids.pump} plan={PUMP_PLAN} intro={1} draw={drawPump} />
      </Placed>
      <Placed to={[-31, -232, 0]}>
        <AssetMarkup id={ids.drive} plan={drive} intro={2} draw={drawDrive} />
      </Placed>
      <Placed from={[-68, -128, 0]} to={[79, -226, 0]}>
        <AirCompressor
          id={ids.compressor}
          plan={{ x: -132, y: -150, w: 128, d: 44, r: 3 }}
          intro={3}
        />
      </Placed>
      <Placed to={[222, -226, 0]} scale={0.76}>
        <AssetMarkup id={ids.generator} plan={GEN_PLAN} draw={gensetSvg} intro={4} />
      </Placed>
      <Markup html={pipes.off} data={{ pipes: "" }} />
      <g data-flows="" />
      <Bollards
        at={[
          [-338, -45],
          [232, -45],
          [281, -178],
        ]}
        intro={5}
      />
      <FirePoint at={[-340, 52]} intro={5} />
      <PalletBay pallet={[245, -96]} jack={[274, -61]} intro={5} />
      <Markup html={lineDeck + transferZone + packZone} data={{ plinth: "" }} />
      <Markup html={pipes.layers[1] ?? ""} data={{ pipes: "" }} />
      <Placed to={[-11, 0, 0]}>
        <CncSpindle id={ids.rough} plan={spindle} intro={6} />
        <CncPendant id={ids.rough} intro={6} />
      </Placed>
      <BufferTray name="b0" at={[-231, -24]} capacity={trayCapacities[0]} intro={7} />
      <Placed to={[118, 0, 0]}>
        <CncSpindle id={ids.finish} plan={spindle} intro={8} />
        <Placed to={[-74, 22, 0]}>
          <CncPendant id={ids.finish} intro={8} />
        </Placed>
      </Placed>
      <RobotBase id={ids.transfer} base={transfer.base} intro={9} />
      <BufferTray name="b1" at={[-109, 25]} capacity={trayCapacities[1]} intro={9} />
      <FeedConveyor intro={10} />
      <RobotArm id={ids.transfer} robot={transfer.id} intro={9} />
      <BufferTray name="b2" at={[-60, -30]} capacity={trayCapacities[2]} intro={10} />
      <HydraulicPress id={ids.press} plan={{ x: -30, y: -12, w: 60, d: 54, r: 3 }} intro={11} />
      <BufferTray name="b3" at={[40, 39]} capacity={trayCapacities[3]} intro={12} />
      <RobotBase id={ids.pack} base={pack.base} intro={14} />
      <InspectionConveyor
        id={ids.inspect}
        packer={ids.pack}
        plan={{ x: 84, y: 1, w: 100, d: 30, r: 3 }}
        intro={13}
      />
      <BufferTray name="b4" at={[180, 38]} capacity={trayCapacities[4]} intro={13} />
    </>
  );
}
