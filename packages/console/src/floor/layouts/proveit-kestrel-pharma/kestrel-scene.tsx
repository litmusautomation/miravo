import { type ReactNode, useMemo } from "react";
import { BOILER_PLAN, boilerSvg } from "../../geometry/boiler";
import { BOOTH_PLAN, boothSvg } from "../../geometry/booth";
import { chillerSvg } from "../../geometry/chiller";
import { COATER_PLAN, coaterSvg } from "../../geometry/coater";
import { compressorSvg } from "../../geometry/compressor";
import {
  CARTONER_PLAN,
  CASE_PLAN,
  CUTTER_PLAN,
  cartonerSvg,
  casePackerSvg,
  cutterSvg,
  POUCH_PLAN,
  pouchSvg,
} from "../../geometry/converting";
import { curingRoomSvg, rackSvg, roomPlan } from "../../geometry/curing";
import { DOCK_PLAN, dockCounterSvg, dockDoorSvg, palletSvg, trailerSvg } from "../../geometry/dock";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { hallBackSvg, hallFrontSvg, roomFrontSvg } from "../../geometry/patch-hall";
import { hcyl } from "../../geometry/patch-parts";
import { padSvg } from "../../geometry/plant";
import { RECEIVER_PLAN, receiverSvg, WATER_PLAN, waterSkidSvg } from "../../geometry/plant-skids";
import { RTU_PLAN, rtuSvg } from "../../geometry/rtu";
import {
  EMS_PLAN,
  emsSvg,
  GAS_PLAN,
  gasMeterSvg,
  METER_PLAN,
  meterCabinetSvg,
  WEATHER_PLAN,
  weatherMastSvg,
} from "../../geometry/site-instruments";
import { floorFlange } from "../../geometry/util-parts";
import { KETTLE_PLAN, kettleSvg, MIXER_PLAN, planetarySvg } from "../../geometry/vessels";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed, Scenery } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import { type KestrelIds, meterRow } from "./assets";
import {
  drawBelts,
  drawCart,
  drawDockMovers,
  drawFeed,
  drawGantry,
  drawGantryNorth,
  drawLoader,
  drawMovers,
  drawQueueCut,
  drawTotes,
} from "./flow-scenery";
import { HALL_SPEC } from "./hall-spec";
import { PIPE_LAYOUT, SERVICE_ENTRY, SERVICE_FEET, WALL_SLEEVES } from "./routes";
import {
  AHU_AT,
  BLDG,
  BOILER_AT,
  BOILER_SCALE,
  BOOTH_AT,
  CARTONER_AT,
  CASE_AT,
  CHILLER_AT,
  CHILLER_LOCAL,
  CHILLER_SCALE,
  COATER_AT,
  COMPRESSOR_LOCAL,
  COMPRESSOR_SCALE,
  COMPRESSORS,
  CUTTER_AT,
  DOCK_AT,
  EMS_AT,
  FLOOR,
  GAS_METER_AT,
  HALL,
  KETTLE_AT,
  METER_DX,
  METER_X0,
  METER_Y,
  MIXERS,
  ORDER,
  PALLETS,
  PIPE_DEPTH,
  POUCH_AT,
  RECEIVER_AT,
  ROOM_A,
  ROOM_B,
  SLOT_DEPTHS,
  TRAILER,
  UTIL,
  WALL_H,
  WATER_AT,
  WEATHER_AT,
} from "./scene";

const COMPRESSOR_PLAN: Plan = { x: -136, y: -152, w: 138, d: 40, r: 3 };
const CHILLER_PLAN: Plan = { x: -248, y: -164, w: 92, d: 58, r: 3 };

const drawFront = (K: Kit): string =>
  hallFrontSvg(K, HALL_SPEC) +
  K.slab(
    {
      x: SERVICE_ENTRY[0],
      y: HALL.y + HALL.d,
      w: SERVICE_ENTRY[1] - SERVICE_ENTRY[0],
      d: 4,
      r: 0.4,
    },
    0,
    SERVICE_ENTRY[2],
    { tone: "mid" },
    2,
    0.3,
  ) +
  WALL_SLEEVES.map(([x, z, r]) => hcyl(K, "y", [x, HALL.y + HALL.d - 1, z], r + 1, 6)).join("");
const drawChiller = (K: Kit, id: string): string => chillerSvg(K, id, "none");
const drawRoomFrontB = (K: Kit): string => roomFrontSvg(K, HALL_SPEC, 0);
const drawRoomFrontA = (K: Kit): string => roomFrontSvg(K, HALL_SPEC, 1);
const drawRoomB = (K: Kit, id: string): string => curingRoomSvg(K, id, ROOM_B, rackSvg(K));
const drawRoomA = (K: Kit, id: string): string => curingRoomSvg(K, id, ROOM_A, rackSvg(K));
const drawCompressor = (K: Kit, id: string): string =>
  compressorSvg(K, id, { barFull: 10, dialFull: 12 });
const drawBoiler = (K: Kit, id: string): string => boilerSvg(K, id, 6, undefined, true);
const drawPallets = (K: Kit): string =>
  PALLETS.map(([x, y], i) => ({ x, y, i }))
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(({ x, y, i }) => palletSvg(K, x, y, i))
    .join("");
const drawTrailer = (K: Kit): string => trailerSvg(K, TRAILER);
const drawDockDoor = (K: Kit): string =>
  dockDoorSvg(K, HALL.x + HALL.w, HALL_SPEC.dock[0], HALL_SPEC.dock[1], 60);
const B_PLAN = roomPlan(ROOM_B);
const A_PLAN = roomPlan(ROOM_A);

function KestrelScene({ ids }: { readonly ids: KestrelIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(
    () =>
      floorSlabSvg(K, FLOOR) +
      padSvg(K, UTIL) +
      padSvg(K, BLDG) +
      hallBackSvg(K, HALL_SPEC) +
      SERVICE_FEET.map(([x, y, r]) => floorFlange(K, x, y, r)).join(""),
    [K],
  );
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k === 0 ? -1e9 : (SLOT_DEPTHS[k - 1] ?? 0)}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const put = (
    id: string,
    c: readonly [number, number],
    plan: Plan,
    intro: number,
    draw: (K: Kit, id: string) => string,
  ) => (
    <Placed to={centre(c)}>
      <AssetMarkup id={id} plan={plan} intro={intro} draw={draw} />
    </Placed>
  );
  const nodes: Record<string, ReactNode> = {
    booth: put(ids.booth, BOOTH_AT, BOOTH_PLAN, 2, boothSvg),
    kettle: put(ids.kettle, KETTLE_AT, KETTLE_PLAN, 3, kettleSvg),
    totes: <Scenery build={drawTotes} intro={3} />,
    coater: put(ids.coater, COATER_AT, COATER_PLAN, 5, coaterSvg),
    feed: <Scenery build={drawFeed} intro={5} />,
    cart: <Scenery build={drawCart} intro={5} />,
    roomB: <AssetMarkup id={ids.roomB} plan={B_PLAN} intro={6} draw={drawRoomB} />,
    roomA: <AssetMarkup id={ids.roomA} plan={A_PLAN} intro={6} draw={drawRoomA} />,
    roomFrontB: <Scenery build={drawRoomFrontB} intro={6} />,
    roomFrontA: <Scenery build={drawRoomFrontA} intro={6} />,
    queueCut: <Scenery build={drawQueueCut} intro={7} />,
    cutter: put(ids.cutter, CUTTER_AT, CUTTER_PLAN, 7, cutterSvg),
    pouch: put(ids.pouch, POUCH_AT, POUCH_PLAN, 7, pouchSvg),
    cartoner: put(ids.cartoner, CARTONER_AT, CARTONER_PLAN, 8, cartonerSvg),
    casePacker: put(ids.casePacker, CASE_AT, CASE_PLAN, 8, casePackerSvg),
    belts: <Scenery build={drawBelts} intro={7} />,
    pallets: <Scenery build={drawPallets} intro={9} />,
    dock: put(ids.dock, DOCK_AT, DOCK_PLAN, 9, dockCounterSvg),
    dockDoor: <Scenery build={drawDockDoor} intro={9} />,
    trailer: <Scenery build={drawTrailer} intro={9} />,
    movers: <Scenery build={drawMovers} intro={9} />,
    dockMovers: <Scenery build={drawDockMovers} intro={9} />,
    gantryNorth: <Scenery build={drawGantryNorth} intro={9} />,
    gantry: <Scenery build={drawGantry} intro={9} />,
    loader: <Scenery build={drawLoader} intro={9} />,
    front: <Scenery build={drawFront} intro={1} />,
    receiver: put(ids.airSys, RECEIVER_AT, RECEIVER_PLAN, 11, receiverSvg),
    chiller: (
      <Placed from={CHILLER_LOCAL} to={centre(CHILLER_AT)} scale={CHILLER_SCALE}>
        <AssetMarkup id={ids.chiller} plan={CHILLER_PLAN} intro={11} draw={drawChiller} />
      </Placed>
    ),
    water: put(ids.water, WATER_AT, WATER_PLAN, 11, waterSkidSvg),
    ahu: put(ids.ahu, AHU_AT, RTU_PLAN, 12, rtuSvg),
    boiler: (
      <Placed to={centre(BOILER_AT)} scale={BOILER_SCALE}>
        <AssetMarkup id={ids.boiler} plan={BOILER_PLAN} intro={12} draw={drawBoiler} />
      </Placed>
    ),
    gasMeter: put(ids.gasMeter, GAS_METER_AT, GAS_PLAN, 12, gasMeterSvg),
    ems: put(ids.ems, EMS_AT, EMS_PLAN, 13, emsSvg),
    weather: (
      <Placed to={[WEATHER_AT[0], WEATHER_AT[1], WALL_H]}>
        <AssetMarkup id={ids.weather} plan={WEATHER_PLAN} intro={13} draw={weatherMastSvg} />
      </Placed>
    ),
  };
  for (const [i, c] of MIXERS.entries())
    nodes[`mixer${i}`] = put(i ? ids.mix2 : ids.mix1, c, MIXER_PLAN, 4, planetarySvg);
  for (const [i, c] of COMPRESSORS.entries())
    nodes[`compressor${i}`] = (
      <Placed from={COMPRESSOR_LOCAL} to={centre(c)} scale={COMPRESSOR_SCALE}>
        <AssetMarkup
          id={i ? ids.ac2 : ids.ac1}
          plan={COMPRESSOR_PLAN}
          intro={10}
          draw={drawCompressor}
        />
      </Placed>
    );
  for (const [i, id] of meterRow(ids).entries())
    nodes[`meter${i}`] = put(
      id,
      [METER_X0 + i * METER_DX, METER_Y],
      METER_PLAN,
      13,
      meterCabinetSvg,
    );

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{nodes[stage.key]}</g>, slot(i + 1)])}
    </>
  );
}

export { KestrelScene };
