import type { AssetDetail, EngineStateSnapshot, LoadedTemplate } from "@miravo/shared";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { useEngineStore } from "@/stores/engine-store";
import { type LineSummary, ownedLine } from "./layouts/layout";
import type { BufferReading, FloorFeed, StationReading } from "./runtime/feed";
import { faultControlsOf, qualityFaultsOf } from "./runtime/status";

type MemberValue = number | string | boolean;

const STATE_POLL_MS = 1_500;

/**
 * The floor's line, station counts and buffer levels together from one engine tick (every
 * `runtime:tick` carries them), so a count never moves against a buffer from another moment; the
 * polled state until a tick lands.
 */
export function coherentLine(
  ticked: readonly LineSummary[] | undefined,
  polled: LineSummary | undefined,
  owned: ReadonlySet<string>,
): LineSummary | undefined {
  return ownedLine(ticked, owned) ?? polled;
}

function useFloorFeed(template: Pick<LoadedTemplate, "assetIds">): {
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
  const polled = ownedLine(stateQuery.data?.lines, owned);
  const line = useEngineStore((s) => coherentLine(s.lines, polled, owned));

  const latest = useRef({ polled, owned, speed: stateQuery.data?.config.timeMultiplier, details });
  latest.current = { polled, owned, speed: stateQuery.data?.config.timeMultiplier, details };

  const feed = useMemo<FloorFeed>(() => {
    const lineNow = (): LineSummary | undefined =>
      coherentLine(useEngineStore.getState().lines, latest.current.polled, latest.current.owned);
    const live = (id: string, member: string): MemberValue | undefined => {
      const value = useEngineStore.getState().memberValues.get(id)?.get(member)?.value;
      if (value !== undefined) return value;
      const detail = latest.current.details.find((q) => q.data?.id === id)?.data;
      return detail?.members[member]?.value ?? undefined;
    };
    return {
      value: live,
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
        const st = lineNow()?.stations.find((s) => s.id === id);
        return st && { state: st.state, good: st.good, scrap: st.scrap };
      },
      buffers(): readonly BufferReading[] {
        return lineNow()?.buffers ?? [];
      },
      faults(id) {
        return useEngineStore.getState().assets.find((a) => a.id === id)?.activeFaults ?? [];
      },
      qualityFaults(id) {
        const detail = latest.current.details.find((q) => q.data?.id === id)?.data;
        const { assets, assetDetails } = useEngineStore.getState();
        const active = assets.find((a) => a.id === id)?.activeFaults ?? [];
        return qualityFaultsOf(active, faultControlsOf(id, assetDetails, detail?.controls.faults));
      },
      engineState() {
        const { connectionState, engineState } = useEngineStore.getState();
        return connectionState === "live" ? engineState : "paused";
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
