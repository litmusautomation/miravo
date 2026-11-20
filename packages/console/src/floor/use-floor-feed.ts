import type { AssetDetail, EngineStateSnapshot, LoadedTemplate } from "@miravo/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { useEngineStore } from "@/stores/engine-store";
import type { BufferReading, FloorFeed, StationReading } from "./runtime/feed";

type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];
type MemberValue = number | string | boolean;

const STATE_POLL_MS = 1_500;

function ownedLine(
  lines: readonly LineSummary[] | undefined,
  owned: ReadonlySet<string>,
): LineSummary | undefined {
  return lines?.find((l) => l.stations.some((st) => owned.has(st.id)));
}

function useFloorFeed(template: LoadedTemplate): {
  readonly feed: FloorFeed;
  readonly line: LineSummary | undefined;
  readonly speed: number;
} {
  const stateQuery = useQuery({
    queryKey: queryKeys.floor.state(),
    queryFn: () => fetchJSON<EngineStateSnapshot>("/state", AdminRoutes.state),
    refetchInterval: STATE_POLL_MS,
  });
  const details = useQueries({
    queries: template.assetIds.map((id) => ({
      queryKey: queryKeys.assets.detail(id),
      queryFn: () => fetchJSON<AssetDetail>(`/assets/${id}`, AdminRoutes.assetDetail),
      staleTime: Number.POSITIVE_INFINITY,
    })),
  });

  const owned = useMemo(() => new Set(template.assetIds), [template.assetIds]);
  const line = ownedLine(stateQuery.data?.lines, owned);

  const latest = useRef({ line, speed: stateQuery.data?.config.timeMultiplier, details });
  latest.current = { line, speed: stateQuery.data?.config.timeMultiplier, details };

  const feed = useMemo<FloorFeed>(() => {
    const live = (id: string, member: string): MemberValue | undefined => {
      const value = useEngineStore.getState().memberValues.get(id)?.get(member)?.value;
      if (value !== undefined) return value;
      const detail = latest.current.details.find((q) => q.data?.id === id)?.data;
      return detail?.members[member]?.value ?? undefined;
    };
    return {
      num(id, member, fallback = 0) {
        const v = live(id, member);
        return typeof v === "number" ? v : typeof v === "boolean" ? Number(v) : fallback;
      },
      param(id, name, fallback = 0) {
        const v = latest.current.details.find((q) => q.data?.id === id)?.data?.parameters[name]
          ?.value;
        return typeof v === "number" ? v : fallback;
      },
      text(id, member) {
        const v = live(id, member);
        return typeof v === "string" ? v : undefined;
      },
      station(id): StationReading | undefined {
        const polled = latest.current.line?.stations.find((st) => st.id === id);
        if (!polled) return undefined;
        const state = live(id, "state_label");
        const good = live(id, "good_count");
        const scrap = live(id, "scrap_count");
        return {
          state: typeof state === "string" ? state : polled.state,
          good: typeof good === "number" ? Math.max(good, polled.good) : polled.good,
          scrap: typeof scrap === "number" ? Math.max(scrap, polled.scrap) : polled.scrap,
        };
      },
      buffers(): readonly BufferReading[] {
        return latest.current.line?.buffers ?? [];
      },
      faults(id) {
        return useEngineStore.getState().assets.find((a) => a.id === id)?.activeFaults ?? [];
      },
      engineState() {
        return useEngineStore.getState().engineState;
      },
      simSpeed() {
        return latest.current.speed ?? useEngineStore.getState().speedMultiplier;
      },
      simTime() {
        return useEngineStore.getState().simulationTime;
      },
    };
  }, []);

  const storeSpeed = useEngineStore((s) => s.speedMultiplier);
  return { feed, line, speed: stateQuery.data?.config.timeMultiplier ?? storeSpeed };
}

export { useFloorFeed };
