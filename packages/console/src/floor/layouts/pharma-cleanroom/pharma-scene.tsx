import { type ReactNode, useMemo } from "react";
import { ahuPlan, ahuSvg } from "../../geometry/ahu";
import { BOILER_PLAN, boilerSvg } from "../../geometry/boiler";
import { chillerSvg } from "../../geometry/chiller";
import {
  mezzanineSvg,
  ROOM_D,
  type RoomSpec,
  roomSvg,
  suiteFrontSvg,
} from "../../geometry/cleanroom";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { RTU_PLAN, rtuSvg } from "../../geometry/rtu";
import { tankPlan, tankSvg } from "../../geometry/tank";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed, Scenery } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import type { PharmaIds } from "./assets";
import { PIPE_LAYOUT } from "./routes";
import {
  ahuAt,
  ahuLen,
  BUFFER,
  BUFFER_AT,
  CHILLER_LOCAL,
  CHILLERS,
  DECK_Z,
  FLOOR,
  MEZZ,
  ORDER,
  PIPE_DEPTH,
  PUMP_LOCAL,
  PUMP_SCALE,
  PUMPS,
  ROOMS,
  RTUS,
  SLOT_DEPTHS,
  STEAM_AT,
  STEAM_SCALE,
  SUITE,
  YARD,
} from "./scene";

const CHILLER_PLAN: Plan = { x: -248, y: -164, w: 92, d: 58, r: 3 };
const BUFFER_PLAN = tankPlan(BUFFER);

const drawPump = (K: Kit, id: string): string => pumpSvg(K, id, "coolantret", true);
const drawBuffer = (K: Kit, id: string): string => tankSvg(K, id, BUFFER);
const drawSteam = (K: Kit, id: string): string => boilerSvg(K, id, 6);
const drawFront = (K: Kit): string => suiteFrontSvg(K, ROOMS);

function PharmaScene({ ids }: { readonly ids: PharmaIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(
    () => floorSlabSvg(K, FLOOR) + K.plinth(SUITE) + K.plinth(YARD) + mezzanineSvg(K, MEZZ, DECK_Z),
    [K],
  );
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k === 0 ? -1e9 : (SLOT_DEPTHS[k - 1] ?? 0)}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const zoneIds: Record<RoomSpec["kind"], string> = {
    gowning: ids.gowning,
    "grade-d": ids.zoneD,
    "grade-c": ids.zoneC,
    "grade-b": ids.zoneB,
  };
  const nodes: Record<string, ReactNode> = {
    buffer: (
      <Placed to={centre(BUFFER_AT)}>
        <AssetMarkup id={ids.buffer} plan={BUFFER_PLAN} intro={14} draw={drawBuffer} />
      </Placed>
    ),
    steam: (
      <Placed to={centre(STEAM_AT)} scale={STEAM_SCALE}>
        <AssetMarkup id={ids.steam} plan={BOILER_PLAN} intro={15} draw={drawSteam} />
      </Placed>
    ),
  };
  for (const [i, r] of ROOMS.entries()) {
    const id = zoneIds[r.kind];
    const drawRoom = (k: Kit, z: string) => roomSvg(k, z, r, i === 0, i < ROOMS.length - 1);
    const roomPlan: Plan = { x: r.x0, y: 0, w: r.x1 - r.x0, d: ROOM_D, r: 2 };
    const len = ahuLen(r);
    nodes[r.kind] = <AssetMarkup id={id} plan={roomPlan} intro={2 + i} draw={drawRoom} />;
    nodes[`ahu-${r.kind}`] = (
      <Placed to={ahuAt(r)}>
        <AssetMarkup id={id} plan={ahuPlan(len)} intro={6 + i} draw={(k, z) => ahuSvg(k, z, len)} />
      </Placed>
    );
  }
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
  for (const [i, c] of RTUS.entries())
    nodes[`rtu${i}`] = (
      <Placed to={centre(c)}>
        <AssetMarkup id={i ? ids.rtuB : ids.rtuA} plan={RTU_PLAN} intro={16 + i} draw={rtuSvg} />
      </Placed>
    );

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{nodes[stage.key]}</g>, slot(i + 1)])}
      <Scenery build={drawFront} intro={18} />
    </>
  );
}

export { PharmaScene };
