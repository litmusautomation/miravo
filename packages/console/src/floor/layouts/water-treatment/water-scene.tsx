import { type ReactNode, useMemo } from "react";
import { basinSvg, channelSvg, outfallSvg, sumpSvg, toteSvg } from "../../geometry/basin";
import { compressorSvg } from "../../geometry/compressor";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { mixerPlan, mixerSvg } from "../../geometry/mixer";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { tankPlan, tankSvg } from "../../geometry/tank";
import type { Kit } from "../../kit/kit";
import type { Plan } from "../../kit/types";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed, Scenery } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import type { WaterIds } from "./assets";
import { AIR_DROP, DOSE_NOZZLE, OUTFALL_PIPE_R, PIPE_LAYOUT, TOTE_OUTLET } from "./routes";
import {
  AERATION,
  BLOWER_AT,
  BLOWER_LOCAL,
  CLARIFIER,
  CLEAR_WELL,
  DISTRIBUTION,
  FLASH_MIX,
  FLOOR,
  INTAKE,
  INTAKE_CHANNEL,
  MIXER,
  MIXER_AT,
  ORDER,
  OUTFALL,
  PIPE_DEPTH,
  PUMP_LOCAL,
  PUMPS,
  RAW_TANK,
  SETTLING,
  SLOT_DEPTHS,
  SUMP,
  TANK_AT,
  TOTE,
  TREATMENT,
} from "./scene";

const BLOWER_PLAN = { x: -132, y: -150, w: 128, d: 44, r: 3 } as const satisfies Plan;

const drawWaterPump = (K: Kit, id: string): string => pumpSvg(K, id, "water", true);
const drawDosePump = (K: Kit, id: string): string => pumpSvg(K, id, "dosing", true);
const drawSludgePump = (K: Kit, id: string): string => pumpSvg(K, id, "sludge", true);
const drawBlower = (K: Kit, id: string): string =>
  compressorSvg(K, id, { barFull: 2.5, dialFull: 4 });
const drawRawTank = (K: Kit, id: string): string => tankSvg(K, id, RAW_TANK);
const drawClarifier = (K: Kit, id: string): string => tankSvg(K, id, CLARIFIER);
const drawClearWell = (K: Kit, id: string): string => tankSvg(K, id, CLEAR_WELL);
const MIXER_PLAN = mixerPlan(MIXER);
const drawMixer = (K: Kit, id: string): string => mixerSvg(K, id, MIXER);

const buildAeration = (K: Kit): string => basinSvg(K, { ...AERATION, drop: AIR_DROP });
const buildFlash = (K: Kit): string => basinSvg(K, { ...FLASH_MIX, nozzle: DOSE_NOZZLE });
const buildChannel = (K: Kit): string => channelSvg(K, INTAKE_CHANNEL, "intake");
const buildSump = (K: Kit): string => sumpSvg(K, SUMP, "sump");
const buildTote = (K: Kit): string => toteSvg(K, TOTE, TOTE_OUTLET[0], TOTE_OUTLET[1]);
const buildOutfall = (K: Kit): string => outfallSvg(K, OUTFALL, OUTFALL_PIPE_R);

function WaterScene({ ids }: { readonly ids: WaterIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(
    () =>
      floorSlabSvg(K, FLOOR) +
      K.plinth(INTAKE) +
      K.plinth(TREATMENT) +
      K.plinth(SETTLING) +
      K.plinth(DISTRIBUTION),
    [K],
  );
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k === 0 ? -1e9 : (SLOT_DEPTHS[k - 1] ?? 0)}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const pump = (
    id: string,
    site: (typeof PUMPS)[keyof typeof PUMPS],
    draw: typeof drawWaterPump,
    intro: number,
  ) => (
    <Placed from={PUMP_LOCAL} to={centre(site.c)} scale={site.scale}>
      <AssetMarkup id={id} plan={PUMP_PLAN} intro={intro} draw={draw} />
    </Placed>
  );
  const nodes: Record<string, ReactNode> = {
    rawTank: (
      <Placed from={[0, 0, 0]} to={centre(TANK_AT.raw)}>
        <AssetMarkup id={ids.rawTank} plan={tankPlan(RAW_TANK)} intro={3} draw={drawRawTank} />
      </Placed>
    ),
    rawA: pump(ids.rawPumpA, PUMPS.rawA, drawWaterPump, 4),
    rawB: pump(ids.rawPumpB, PUMPS.rawB, drawWaterPump, 5),
    channel: <Scenery build={buildChannel} intro={1} />,
    aeration: <Scenery build={buildAeration} intro={1} />,
    flash: <Scenery build={buildFlash} intro={1} />,
    mixer: (
      <Placed from={[0, 0, 0]} to={MIXER_AT}>
        <AssetMarkup id={ids.mixer} plan={MIXER_PLAN} intro={9} draw={drawMixer} />
      </Placed>
    ),
    blower: (
      <Placed from={BLOWER_LOCAL} to={BLOWER_AT}>
        <AssetMarkup id={ids.blower} plan={BLOWER_PLAN} intro={6} draw={drawBlower} />
      </Placed>
    ),
    dose: pump(ids.dosePump, PUMPS.dose, drawDosePump, 7),
    tote: <Scenery build={buildTote} intro={2} />,
    clarifier: (
      <Placed from={[0, 0, 0]} to={centre(TANK_AT.clarifier)}>
        <AssetMarkup id={ids.clarifier} plan={tankPlan(CLARIFIER)} intro={8} draw={drawClarifier} />
      </Placed>
    ),
    sludge: pump(ids.sludgePump, PUMPS.sludge, drawSludgePump, 10),
    sump: <Scenery build={buildSump} intro={2} />,
    clearWell: (
      <Placed from={[0, 0, 0]} to={centre(TANK_AT.clearWell)}>
        <AssetMarkup
          id={ids.clearWell}
          plan={tankPlan(CLEAR_WELL)}
          intro={11}
          draw={drawClearWell}
        />
      </Placed>
    ),
    distA: pump(ids.distPumpA, PUMPS.distA, drawWaterPump, 12),
    distB: pump(ids.distPumpB, PUMPS.distB, drawWaterPump, 13),
    outfall: <Scenery build={buildOutfall} intro={2} />,
  };

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{nodes[stage.key]}</g>, slot(i + 1)])}
    </>
  );
}

export { WaterScene };
