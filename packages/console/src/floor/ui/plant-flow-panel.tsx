import type { EngineStateSnapshot } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { formatLargeIntegerCount } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import type { FloorThing } from "../layouts/layout";
import type { AssetStatus } from "../runtime";
import { AreasPanel } from "./areas-panel";
import { Kpi } from "./status-kit";

const STATE_POLL_MS = 1_500;

/**
 * Overview of a plant-flow floor: what the last station shipped, the lots held in curing or
 * storage, and the lots QA released or rejected (plant-flow members from the polled engine state,
 * summed over the floor's things), then every machine by area. Units differ from stage to stage (kg, racks, cases), so
 * there is no line-wide yield.
 */
function PlantFlowPanel({
  things,
  status,
  onSelect,
}: {
  readonly things: readonly FloorThing[];
  readonly status: (key: string) => AssetStatus;
  readonly onSelect: (key: string) => void;
}) {
  const { data, isError, errorUpdateCount } = useQuery({
    queryKey: queryKeys.floor.state(),
    queryFn: () => fetchJSON<EngineStateSnapshot>("/state", AdminRoutes.state),
    refetchInterval: STATE_POLL_MS,
  });
  const production = new Map(data?.assets.map((a) => [a.id, a.production]));
  const read = (id: string | undefined, member: string): number => {
    const v = production.get(id ?? "")?.[member];
    return typeof v === "number" ? v : 0;
  };
  const sum = (member: string): number => things.reduce((n, t) => n + read(t.assetId, member), 0);
  const shipped = read(things.filter((t) => t.kind === "station").at(-1)?.assetId, "good_count");
  const shown = (value: string): string => (data ? value : "—");
  const failing = isError || (!data && errorUpdateCount > 0);

  return (
    <>
      <div className="grid grid-cols-3 gap-3 px-4 pt-4 [&>div]:justify-between">
        <Kpi label="Shipped" value={shown(formatLargeIntegerCount(shipped))} />
        <Kpi label="Lots held" value={shown(String(sum("lots_held")))} />
        <Kpi
          label="Released / rejected"
          value={shown(`${sum("lots_released")} / ${sum("lots_rejected")}`)}
        />
      </div>
      {failing ? (
        <p role="status" className="px-4 pt-2 text-[11px] text-warning">
          Lot counts unavailable. Retrying.
        </p>
      ) : null}
      <AreasPanel things={things} status={status} onSelect={onSelect} />
    </>
  );
}

export { PlantFlowPanel };
