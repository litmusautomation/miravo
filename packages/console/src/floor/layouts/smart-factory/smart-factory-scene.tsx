import { useMemo } from "react";
import { chillerSvg } from "../../geometry/chiller";
import { RECEIVER_PLAN, receiverSvg } from "../../geometry/plant-skids";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { walkwaySvg } from "../../geometry/walkway";
import { translateAlong } from "../../kit/iso";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AirCompressor } from "../../machines/air-compressor";
import { Amr } from "../../machines/amr";
import { BufferTray } from "../../machines/buffer-tray";
import { CncPendant, CncSpindle } from "../../machines/cnc-spindle";
import { FeedConveyor } from "../../machines/feed-conveyor";
import { HydraulicPress } from "../../machines/hydraulic-press";
import { InspectionConveyor } from "../../machines/inspection-conveyor";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { Placed } from "../../machines/placed";
import { RobotArm, RobotBase } from "../../machines/robot-cell";
import {
  Bollards,
  FirePoint,
  MotorControlCentre,
  PalletBay,
  useDrains,
  useRobotZone,
} from "../../machines/shop-props";
import { usePipes } from "../../machines/utility-pipes";
import { WashConveyor } from "../../machines/wash-conveyor";
import type { SmartFactoryIds } from "./assets";
import {
  BENCH,
  COMP_AT,
  COMP_LOCAL,
  floorSvg,
  P,
  PIPE_LAYOUT,
  PUMP_AT,
  PUMP_LOCAL,
  PUMP_SCALE,
  RECEIVER_AT,
  RECEIVER_SCALE,
  ROBOTS,
  SHIFT,
  UTIL,
} from "./scene";

const PLANS = {
  chiller: { x: -248, y: -164, w: 92, d: 58, r: 3 },
  comp: { x: -132, y: -150, w: 128, d: 44, r: 3 },
  cnc: { x: -304, y: -22, w: 74, d: 70, r: 3 },
  wash: { x: -176, y: 1, w: 92, d: 30, r: 3 },
  press: { x: -30, y: -12, w: 60, d: 54, r: 3 },
  test: { x: 84, y: 1, w: 100, d: 30, r: 3 },
} as const satisfies Record<string, Plan>;

const drawPump = (K: Kit, id: string): string => pumpSvg(K, id, "coolant", true);
const drawChiller = (K: Kit, id: string): string => chillerSvg(K, id, "side");

const BOLLARDS = [
  [-326, -42],
  [230, -42],
] as const;

const UNLOAD = ROBOTS[0];
const PACKER = ROBOTS[1];

function SmartFactoryScene({ ids }: { readonly ids: SmartFactoryIds }) {
  if (!UNLOAD || !PACKER) throw new Error("Smart Factory layout needs two robots in ROBOTS.");
  const K = useFloorKit();
  const drains = useDrains();
  const pipes = usePipes(PIPE_LAYOUT, BENCH.y);
  const unloadZone = useRobotZone(UNLOAD.base);
  const packerZone = useRobotZone(PACKER.base);
  const floor = useMemo(() => floorSvg(K), [K]);
  const utilPlinth = useMemo(() => K.plinth(UTIL), [K]);
  const bench = useMemo(() => K.plinth(BENCH) + walkwaySvg(K, BENCH), [K]);

  return (
    <>
      <Markup html={floor + drains} data={{ plinth: "" }} />
      <MotorControlCentre intro={0} />
      <g transform={translateAlong(P, SHIFT)}>
        <Markup html={utilPlinth} data={{ plinth: "" }} />
        <AssetMarkup id={ids.chiller} plan={PLANS.chiller} intro={1} draw={drawChiller} />
        <Placed from={PUMP_LOCAL} to={PUMP_AT} scale={PUMP_SCALE}>
          <AssetMarkup id={ids.pump} plan={PUMP_PLAN} intro={2} draw={drawPump} />
        </Placed>
        <Placed from={COMP_LOCAL} to={COMP_AT}>
          <AirCompressor id={ids.comp} plan={PLANS.comp} intro={3} />
        </Placed>
        <Placed to={RECEIVER_AT} scale={RECEIVER_SCALE}>
          <AssetMarkup id={ids.receiver} plan={RECEIVER_PLAN} intro={3} draw={receiverSvg} />
        </Placed>
      </g>
      <Markup html={`${pipes.off}<g data-flows=""></g>`} data={{ pipes: "" }} />
      <FirePoint at={[-328, 54]} intro={4} />
      <Bollards at={BOLLARDS} intro={5} />
      <PalletBay pallet={[100, -98]} jack={[155, -79.5]} intro={6} />
      <Markup html={bench + unloadZone + packerZone} data={{ plinth: "" }} />
      <Markup html={pipes.on} data={{ pipes: "" }} />
      <CncSpindle id={ids.cnc} plan={PLANS.cnc} intro={7} />
      <RobotBase id={ids.robot} base={UNLOAD.base} intro={8} />
      <BufferTray name="b0" at={[-220, 2]} capacity={10} intro={9} />
      <RobotArm id={ids.robot} robot={UNLOAD.id} intro={8} />
      <CncPendant id={ids.cnc} intro={10} />
      <BufferTray name="b1" at={[-78, -28]} capacity={5} intro={11} />
      <WashConveyor id={ids.wash} robot={ids.robot} plan={PLANS.wash} intro={12} />
      <FeedConveyor intro={13} />
      <HydraulicPress id={ids.press} plan={PLANS.press} intro={14} />
      <BufferTray name="b2" at={[40, 46]} capacity={5} intro={15} />
      <RobotBase id={ids.packer} base={PACKER.base} intro={16} />
      <InspectionConveyor id={ids.test} packer={ids.packer} plan={PLANS.test} intro={17} />
      <g data-fx-slot={ids.packer} />
      <Amr id={ids.amr} intro={18} />
    </>
  );
}

export { SmartFactoryScene };
