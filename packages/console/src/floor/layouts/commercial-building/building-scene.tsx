import { type ReactNode, useMemo } from "react";
import { ahuSvg } from "../../geometry/ahu";
import { BOILER_PLAN, boilerSvg } from "../../geometry/boiler";
import { chillerSvg } from "../../geometry/chiller";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { plazaSvg, transformerSvg, trenchSvg } from "../../geometry/forecourt";
import { GEN_PLAN, gensetSvg } from "../../geometry/genset";
import { electricalRoomSvg, flueSvg, padSvg, wallSvg } from "../../geometry/plant";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { RTU_PLAN, rtuSvg } from "../../geometry/rtu";
import {
  GAS_PLAN,
  gasMeterSvg,
  METER_PLAN,
  meterCabinetSvg,
  WEATHER_PLAN,
  weatherMastSvg,
} from "../../geometry/site-instruments";
import {
  columnsSvg,
  EDGE_X,
  FLOOR_Z,
  groundSvg,
  ROOF_Z,
  RTU_CURB,
  RTU_SCALE,
  RTU_XS,
  RTU_Y,
  roofSvg,
  SLAB,
  slabSvg,
  towerShellSvg,
  windowsSvg,
} from "../../geometry/tower";
import { ahuBoxSvg, interiorSvg } from "../../geometry/tower-interior";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import type { BuildingIds } from "./assets";
import { GLAND, PIPE_LAYOUT } from "./routes";
import {
  AHU_LEN,
  AHU_PLAN,
  AHU_XS,
  AHU_Y,
  BOILER_AT,
  BOILER_PAD,
  BOILER_WALL,
  BOILER_WALL_H,
  CHILLER_AT,
  CHILLER_LOCAL,
  ELEC_H,
  ELEC_ROOM,
  FLOOR,
  FLUE_AT,
  FLUE_R,
  FLUE_TOP,
  GAS_AT,
  GEN_BACK_WALL,
  GEN_PAD,
  GEN_WALL_H,
  GEN_WEST_WALL,
  GENSET_AT,
  MECH_BACK_WALL,
  MECH_SITE,
  MECH_WALL_H,
  MECH_WEST_WALL,
  ORDER,
  PIPE_DEPTH,
  PUMP_LOCAL,
  PUMP_SCALES,
  PUMPS,
  STUB_HALF,
  TOWER_SITE,
  WALL_SLOT,
} from "./scene";

const CHILLER_PLAN: Plan = { x: -248, y: -164, w: 92, d: 58, r: 3 };
const BOILER_BASE_Z = 0;

const drawControls = (K: Kit, id: string): string =>
  K.slab(METER_PLAN, 0, 37, { tone: "mid" }, 2, 0.4) + K.hmi(id, 7, -8, 8, 14, 29);
const drawRtu = (K: Kit, id: string): string => rtuSvg(K, id, "downshot");
const drawBoiler = (K: Kit, id: string): string =>
  boilerSvg(K, id, 7, FLUE_TOP - BOILER_BASE_Z, true);
const drawChwPump = (K: Kit, id: string): string => pumpSvg(K, id, "coolantret", true);
const drawHwPump = (K: Kit, id: string): string => pumpSvg(K, id, "hotret", true);
const drawAhu = (K: Kit, id: string): string =>
  ahuSvg(K, id, AHU_LEN, {
    humidifier: false,
    filterGauge: false,
    fanHook: "data-vfan",
    stubHalf: STUB_HALF,
    motor: true,
  });

const SLAB_EDGES = [FLOOR_Z[1] - SLAB / 2, FLOOR_Z[2] - SLAB / 2, ROOF_Z - SLAB / 2];

function yardBase(K: Kit): string {
  return (
    floorSlabSvg(K, FLOOR) +
    K.plinth(TOWER_SITE) +
    K.plinth(MECH_SITE) +
    plazaSvg(K) +
    trenchSvg(K, ELEC_ROOM.x) +
    padSvg(K, BOILER_PAD) +
    padSvg(K, GEN_PAD) +
    wallSvg(K, BOILER_WALL, BOILER_WALL_H, "south", {
      louvres: [
        [30, 50],
        [100, 120],
        [170, 190],
      ],
    }) +
    wallSvg(K, MECH_BACK_WALL, MECH_WALL_H, "south", {
      louvres: [
        [60, 90],
        [130, 160],
        [200, 230],
        [260, 290],
      ],
    }) +
    wallSvg(K, MECH_WEST_WALL, MECH_WALL_H, "east", { doors: [[60, 80]] })
  );
}

const drawFlue = (K: Kit): string =>
  flueSvg(
    K,
    FLUE_AT,
    FLUE_R,
    112,
    FLUE_TOP,
    SLAB_EDGES.map((z) => ({ z, toX: EDGE_X })),
  );
const drawElec = (K: Kit): string => electricalRoomSvg(K, ELEC_ROOM, ELEC_H, GLAND);
const drawGenBack = (K: Kit): string =>
  wallSvg(K, GEN_BACK_WALL, GEN_WALL_H, "south", {
    louvres: [
      [128, 158],
      [200, 230],
    ],
  });
const drawGenWest = (K: Kit): string =>
  wallSvg(K, GEN_WEST_WALL, GEN_WALL_H, "east", { louvres: [[20, 50]], doors: [[56, 74]] });

function BuildingScene({ ids }: { readonly ids: BuildingIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(() => yardBase(K), [K]);
  const shell = useMemo(() => groundSvg(K) + towerShellSvg(K), [K]);
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const rtuIds = [ids.rtu1, ids.rtu2, ids.rtu3];
  const storeys: ReactNode[] = [];
  for (const [f, id] of rtuIds.entries()) {
    storeys.push(
      f > 0 ? <Markup key={`slab${f}`} html={slabSvg(K, f)} /> : null,
      <Markup key={`win${f}`} html={windowsSvg(K, f)} />,
      slot(WALL_SLOT + f),
      <Markup key={`in${f}`} asset={id} intro={2 + f} html={interiorSvg(K, f)} />,
      f === 0 ? <Markup key="ahu-box" asset={ids.fanA} intro={5} html={ahuBoxSvg(K)} /> : null,
      slot(1 + f),
      <Markup key={`col${f}`} html={columnsSvg(K, f)} />,
    );
  }
  const yard: Record<string, ReactNode> = {
    chiller: (
      <Placed from={CHILLER_LOCAL} to={centre(CHILLER_AT)}>
        <AssetMarkup id={ids.chiller} plan={CHILLER_PLAN} intro={12} draw={chillerSvg} />
      </Placed>
    ),
    boiler: (
      <Placed to={centre(BOILER_AT)}>
        <AssetMarkup id={ids.boiler} plan={BOILER_PLAN} intro={13} draw={drawBoiler} />
      </Placed>
    ),
    flue: <Markup html={useMemo(() => drawFlue(K), [K])} intro={13} />,
    xfmr: <Markup html={useMemo(() => transformerSvg(K), [K])} intro={16} />,
    elec: <Markup html={useMemo(() => drawElec(K), [K])} intro={16} />,
    "gen-back": <Markup html={useMemo(() => drawGenBack(K), [K])} intro={15} />,
    "gen-west": <Markup html={useMemo(() => drawGenWest(K), [K])} intro={15} />,
    genset: (
      <g className="gen-set">
        <Placed to={centre(GENSET_AT)}>
          <AssetMarkup id={ids.genset} plan={GEN_PLAN} intro={16} draw={gensetSvg} />
        </Placed>
      </g>
    ),
  };
  for (const [i, [x, y]] of PUMPS.entries())
    yard[`pump${i}`] = (
      <Placed from={PUMP_LOCAL} to={centre([x, y])} scale={PUMP_SCALES[i as 0 | 1]}>
        <AssetMarkup
          id={i ? ids.hwPump : ids.chwPump}
          plan={PUMP_PLAN}
          intro={14 + i}
          draw={i ? drawHwPump : drawChwPump}
        />
      </Placed>
    );
  for (const [i, x] of AHU_XS.entries())
    yard[`ahu${i}`] = (
      <Placed to={centre([x, AHU_Y])}>
        <AssetMarkup id={i ? ids.fanB : ids.fanA} plan={AHU_PLAN} intro={10 + i} draw={drawAhu} />
      </Placed>
    );

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      <Markup html={shell} />
      {storeys}
      <Markup html={roofSvg(K)} />
      <Placed to={[-317, -252, ROOF_Z + 14]}>
        <AssetMarkup id={ids.weather} plan={WEATHER_PLAN} intro={6} draw={weatherMastSvg} />
      </Placed>
      {RTU_XS.map((x, i) => (
        <Placed key={x} to={[x, RTU_Y, ROOF_Z + RTU_CURB]} scale={RTU_SCALE}>
          <AssetMarkup id={rtuIds[i] ?? ""} plan={RTU_PLAN} intro={6 + i} draw={drawRtu} />
        </Placed>
      ))}
      {[ids.bms, ids.main, ids.floor1, ids.floor2, ids.floor3, ids.plant].map((id, i) => (
        <Placed key={id} to={[-246 + i * 24, -134, 0]} scale={0.8}>
          <AssetMarkup
            id={id}
            plan={METER_PLAN}
            intro={16}
            draw={id === ids.bms ? drawControls : meterCabinetSvg}
          />
        </Placed>
      ))}
      <Placed to={centre(GAS_AT)}>
        <AssetMarkup id={ids.gas} plan={GAS_PLAN} intro={13} draw={gasMeterSvg} />
      </Placed>
      {slot(4)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{yard[stage.key]}</g>, slot(5 + i)])}
    </>
  );
}

export { BuildingScene };
