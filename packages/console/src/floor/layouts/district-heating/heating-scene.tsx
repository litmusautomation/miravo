import { type ReactNode, useMemo } from "react";
import { BOILER_PLAN, boilerSvg } from "../../geometry/boiler";
import { type BuildingSpec, buildingSvg } from "../../geometry/building";
import { floorSlabSvg } from "../../geometry/floor-slab";
import { PUMP_PLAN, pumpSvg } from "../../geometry/pump";
import { SUB_PLAN, substationSvg } from "../../geometry/substation";
import { tankPlan, tankSvg } from "../../geometry/tank";
import type { Kit } from "../../kit/kit";
import { AssetMarkup, Markup, useFloorKit } from "../../machines/markup";
import { centre, Placed } from "../../machines/placed";
import { usePipes } from "../../machines/utility-pipes";
import type { HeatingIds } from "./assets";
import { PIPE_LAYOUT } from "./routes";
import {
  ACCUMULATOR,
  ACCUMULATOR_AT,
  BOILERS,
  FLOOR,
  ORDER,
  PIPE_DEPTH,
  PLANT,
  PUMP_LOCAL,
  PUMPHOUSE,
  PUMPS,
  type PumpSite,
  SITES,
  SLOT_DEPTHS,
  STREET,
} from "./scene";

const drawBoiler = (K: Kit, id: string): string => boilerSvg(K, id, 10);
const drawReturnPump = (K: Kit, id: string): string => pumpSvg(K, id, "heatret", true);
const drawSupplyPump = (K: Kit, id: string): string => pumpSvg(K, id, "heat", true);
const drawAccumulator = (K: Kit, id: string): string => tankSvg(K, id, ACCUMULATOR);
const ACCUMULATOR_PLAN = tankPlan(ACCUMULATOR);

function Building({
  id,
  spec,
  intro,
}: {
  readonly id: string;
  readonly spec: BuildingSpec;
  readonly intro: number;
}) {
  const K = useFloorKit();
  const html = useMemo(() => buildingSvg(K, spec), [K, spec]);
  return <Markup html={html} asset={id} intro={intro} />;
}

function HeatingScene({ ids }: { readonly ids: HeatingIds }) {
  const K = useFloorKit();
  const pipes = usePipes(PIPE_LAYOUT, PIPE_DEPTH);
  const base = useMemo(
    () => floorSlabSvg(K, FLOOR) + K.plinth(PLANT) + K.plinth(PUMPHOUSE) + K.plinth(STREET),
    [K],
  );
  const slot = (k: number) => (
    <Markup
      key={`pipes-${k}`}
      html={`${pipes.layers[k] ?? ""}<g data-flows="${k}" data-depth="${k === 0 ? -1e9 : (SLOT_DEPTHS[k - 1] ?? 0)}"></g>`}
      data={{ pipes: "" }}
    />
  );
  const pump = (id: string, site: PumpSite, draw: typeof drawSupplyPump, intro: number) => (
    <Placed from={PUMP_LOCAL} to={centre(site.c)} scale={site.scale}>
      <AssetMarkup id={id} plan={PUMP_PLAN} intro={intro} draw={draw} />
    </Placed>
  );
  const boilerIds = [ids.boilerA, ids.boilerB, ids.boilerC];
  const siteIds = {
    hospital: ids.hospital,
    university: ids.university,
    residential: ids.residential,
    office: ids.office,
  };
  const nodes: Record<string, ReactNode> = {
    accumulator: (
      <Placed to={centre(ACCUMULATOR_AT)}>
        <AssetMarkup
          id={ids.accumulator}
          plan={ACCUMULATOR_PLAN}
          intro={5}
          draw={drawAccumulator}
        />
      </Placed>
    ),
    primaryA: pump(ids.primaryA, PUMPS.primaryA, drawReturnPump, 6),
    primaryB: pump(ids.primaryB, PUMPS.primaryB, drawReturnPump, 7),
    networkA: pump(ids.networkA, PUMPS.networkA, drawSupplyPump, 8),
    networkB: pump(ids.networkB, PUMPS.networkB, drawSupplyPump, 9),
  };
  for (const [i, c] of BOILERS.entries())
    nodes[`boiler${i}`] = (
      <Placed to={centre(c)}>
        <AssetMarkup id={boilerIds[i] ?? ""} plan={BOILER_PLAN} intro={2 + i} draw={drawBoiler} />
      </Placed>
    );
  for (const [i, s] of SITES.entries()) {
    const id = siteIds[s.key];
    nodes[`${s.key}-building`] = <Building id={id} spec={s.building} intro={10 + i} />;
    nodes[s.key] = (
      <Placed to={centre(s.skid)}>
        <AssetMarkup id={id} plan={SUB_PLAN} intro={11 + i} draw={substationSvg} />
      </Placed>
    );
  }

  return (
    <>
      <Markup html={base} data={{ plinth: "" }} />
      {slot(0)}
      {ORDER.flatMap((stage, i) => [<g key={stage.key}>{nodes[stage.key]}</g>, slot(i + 1)])}
    </>
  );
}

export { HeatingScene };
