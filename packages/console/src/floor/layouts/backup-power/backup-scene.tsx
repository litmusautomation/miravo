import { type ReactNode, useMemo } from "react";
import { chillerSvg } from "../../geometry/chiller";
import { compressorSvg } from "../../geometry/compressor";
import { dataHallSvg } from "../../geometry/datahall";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { GEN_PLAN, gensetSvg } from "../../geometry/genset";
import { RECEIVER_PLAN, receiverSvg } from "../../geometry/plant-skids";
import { backWallSvg, bundSvg, fillValveSvg, trenchSvg } from "../../geometry/power-yard";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { switchgearSvg } from "../../geometry/switchgear";
import { tankPlan, tankSvg } from "../../geometry/tank";
import { VENT_PLAN, ventFanSvg } from "../../geometry/ventfan";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed, Scenery } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import type { BackupIds } from "./assets";
import { PIPE_LAYOUT } from "./routes";
import {
  BACK_WALL,
  BACK_WALL_H,
  BULK,
  BULK_AT,
  BUND,
  CHILLER_LOCAL,
  CHILLERS,
  COMPRESSOR_AT,
  COMPRESSOR_LOCAL,
  DAY,
  DAY_AT,
  FLOOR,
  GENS,
  HALL,
  HALL_RETURN_X,
  HALL_SUPPLY_X,
  LINEUP,
  ORDER,
  PIPE_DEPTH,
  PLANT,
  POWER,
  PUMP_LOCAL,
  PUMP_SCALE,
  PUMPS,
  RECEIVER_AT,
  SLOT_DEPTHS,
  SUCTION_FACE,
  SUPPLY_Z,
  TRENCH,
  VALVE_X,
  VALVE_Y0,
  VENT_AT,
  XFER_Z,
} from "./scene";

const CHILLER_PLAN: Plan = { x: -248, y: -164, w: 92, d: 58, r: 3 };
const COMPRESSOR_PLAN: Plan = { x: -136, y: -152, w: 138, d: 40, r: 3 };
const BULK_PLAN = tankPlan(BULK);
const DAY_PLAN = tankPlan(DAY);

const drawPump = (K: Kit, id: string): string => pumpSvg(K, id, "coolantret", true);
const drawBulk = (K: Kit, id: string): string => tankSvg(K, id, BULK);
const drawDay = (K: Kit, id: string): string => tankSvg(K, id, DAY);
const drawCompressor = (K: Kit, id: string): string =>
  compressorSvg(K, id, { barFull: 10, dialFull: 12 });
const drawHall = (K: Kit): string =>
  dataHallSvg(K, HALL, [
    { x: HALL_SUPPLY_X, z: SUPPLY_Z, r: 2.6 },
    { x: HALL_RETURN_X, z: SUCTION_FACE[2], r: 2.6 },
  ]);
const drawLineup = (K: Kit, id: string): string =>
  switchgearSvg(K, LINEUP, HALL.x) + K.andon(id, LINEUP.x + 8, LINEUP.y + 12, 59);
const drawValve = (K: Kit): string => fillValveSvg(K, [VALVE_X, VALVE_Y0, XFER_Z]);
const drawBundBack = (K: Kit): string => bundSvg(K, BUND, "back");
const drawBundFront = (K: Kit): string => bundSvg(K, BUND, "front");

function BackupScene({ ids }: { readonly ids: BackupIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(
    () =>
      floorSlabSvg(K, FLOOR) +
      K.plinth(POWER) +
      K.plinth(PLANT) +
      trenchSvg(K, TRENCH) +
      backWallSvg(
        K,
        BACK_WALL,
        BACK_WALL_H,
        GENS.map(([x]) => x),
      ),
    [K],
  );
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k === 0 ? -1e9 : (SLOT_DEPTHS[k - 1] ?? 0)}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const genIds = [ids.genA, ids.genB, ids.genC];
  const nodes: Record<string, ReactNode> = {
    "bund-back": <Scenery build={drawBundBack} intro={1} />,
    bulk: (
      <g className="fuel-tank">
        <Placed to={centre(BULK_AT)}>
          <AssetMarkup id={ids.bulk} plan={BULK_PLAN} intro={2} draw={drawBulk} />
        </Placed>
      </g>
    ),
    "bund-front": <Scenery build={drawBundFront} intro={2} />,
    valve: <Scenery build={drawValve} intro={3} />,
    day: (
      <g className="fuel-tank">
        <Placed to={centre(DAY_AT)}>
          <AssetMarkup id={ids.day} plan={DAY_PLAN} intro={3} draw={drawDay} />
        </Placed>
      </g>
    ),
    vent: (
      <Placed to={centre(VENT_AT)}>
        <AssetMarkup id={ids.fan} plan={VENT_PLAN} intro={9} draw={ventFanSvg} />
      </Placed>
    ),
    lineup: <AssetMarkup id={ids.switchgear} plan={LINEUP} intro={8} draw={drawLineup} />,
    receiver: (
      <Placed to={centre(RECEIVER_AT)}>
        <AssetMarkup id={ids.receiver} plan={RECEIVER_PLAN} intro={13} draw={receiverSvg} />
      </Placed>
    ),
    hall: <Scenery build={drawHall} intro={8} />,
    compressor: (
      <Placed from={COMPRESSOR_LOCAL} to={centre(COMPRESSOR_AT)}>
        <AssetMarkup id={ids.compressor} plan={COMPRESSOR_PLAN} intro={13} draw={drawCompressor} />
      </Placed>
    ),
  };
  for (const [i, c] of GENS.entries())
    nodes[`gen${i}`] = (
      <g className="gen-set">
        <Placed to={centre(c)}>
          <AssetMarkup id={genIds[i] ?? ""} plan={GEN_PLAN} intro={4 + i} draw={gensetSvg} />
        </Placed>
      </g>
    );
  for (const [i, c] of CHILLERS.entries())
    nodes[`chiller${i}`] = (
      <Placed from={CHILLER_LOCAL} to={centre(c)}>
        <AssetMarkup
          id={i ? ids.chillerB : ids.chillerA}
          plan={CHILLER_PLAN}
          intro={10 + i}
          draw={chillerSvg}
        />
      </Placed>
    );
  for (const [i, c] of PUMPS.entries())
    nodes[`pump${i}`] = (
      <Placed from={PUMP_LOCAL} to={centre(c)} scale={PUMP_SCALE}>
        <AssetMarkup
          id={i ? ids.pumpB : ids.pumpA}
          plan={PUMP_PLAN}
          intro={12 + i}
          draw={drawPump}
        />
      </Placed>
    );

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{nodes[stage.key]}</g>, slot(i + 1)])}
    </>
  );
}

export { BackupScene };
