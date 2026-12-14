import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { requestJSON } from "@/lib/api";
import { getErrorDescription, getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { commandBlockedReason } from "@/lib/runtime-link";
import { useEngineStore } from "@/stores/engine-store";
import { presenterView } from "./presenter-actions";
import {
  AdminRoutes,
  type DetroitPresenterCommand,
  type DetroitPresenterState,
} from "./presenter-contract";

const path = "/detroit/presenter";
const queryKey = queryKeys.floor.detroitPresenter();
const poll = 1_000;
type Runtime = ReturnType<typeof useEngineStore.getState>;
type WithoutId<T> = T extends unknown ? Omit<T, "requestId"> : never;
type Action = WithoutId<DetroitPresenterCommand>;

export function reading(store: Runtime, asset: string, member: string) {
  const id = `acme-detroit-${asset}`;
  if (store.assets.find((a) => a.id === id)?.isQuarantined) return;
  const sample =
    store.memberValues.get(id)?.get(member) ??
    store.assetDetails.find((d) => d.id === id)?.members.find((m) => m.name === member);
  return sample?.quality === "good" ? sample.value : undefined;
}

function readiness(store: Runtime) {
  return {
    link: commandBlockedReason(store.connectionState),
    run: reading(store, "cnc-op10", "run_id"),
    speed: store.speedMultiplier,
    running: store.engineState === "running",
    lastTick: store.lastTickReceivedAt,
  };
}

function unavailable(snapshot: ReturnType<typeof readiness>, now: number) {
  if (snapshot.speed !== 1) return "Set the floor speed to 1× to run a drill.";
  if (!snapshot.running) return "Resume the simulation to see current readings.";
  if (now - snapshot.lastTick >= 3 * poll || now < snapshot.lastTick)
    return "Waiting for a fresh simulation tick.";
  return null;
}

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // The lab may serve the console over HTTP, where randomUUID is unavailable.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
}

export function usePresenterStatus(enabled: boolean, watch = false) {
  return useQuery({
    enabled,
    queryKey,
    queryFn: ({ signal }) =>
      requestJSON<DetroitPresenterState>(path, AdminRoutes.detroitPresenter, {
        init: {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(3 * poll)]),
        },
      }),
    refetchInterval: watch ? poll : false,
    refetchOnWindowFocus: true,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function usePresenter(operator: string) {
  const client = useQueryClient();
  const runtime = useEngineStore(useShallow(readiness));
  const status = usePresenterStatus(true, true);
  const busy = useIsMutating({ mutationKey: queryKey }) > 0;
  const [, refresh] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => refresh((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, []);
  const localNow = Date.now();
  const { data, dataUpdatedAt } = status;
  const delay = localNow - dataUpdatedAt;
  const stale = delay >= 3 * poll || delay < 0;
  const issue =
    runtime.link ??
    (stale
      ? "Presenter status is stale. Waiting for an update."
      : runtime.run !== data?.runId || (data?.session && data.session.runId !== data.runId)
        ? "Waiting for the floor and presenter to share a run."
        : null);
  const blocked = unavailable(runtime, localNow);
  const mutation = useMutation({
    mutationKey: queryKey,
    networkMode: "always",
    retry: false,
    mutationFn: (action: Action) => {
      const current = readiness(useEngineStore.getState());
      const time = Date.now();
      if (
        current.link ||
        issue ||
        !data ||
        time < dataUpdatedAt ||
        time - dataUpdatedAt >= 3 * poll ||
        !presenterView(data, operator, time, dataUpdatedAt).actions[action.action] ||
        current.run !== action.runId ||
        (action.action !== "cancel" && unavailable(current, time))
      )
        throw new Error("Wait for fresh Detroit readings before trying again.");
      return requestJSON<DetroitPresenterState>(path, AdminRoutes.detroitPresenterCommand, {
        body: { ...action, requestId: requestId() },
        init: { signal: AbortSignal.timeout(6000) },
      });
    },
    gcTime: 0,
    onError: (error) =>
      toast.error(getErrorMessage(error, "Check the drill state before retrying."), {
        description: getErrorDescription(error),
      }),
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  const view =
    data && !status.isError && !issue
      ? presenterView(data, operator, localNow, dataUpdatedAt)
      : { now: 0, actions: {} };
  return { status, ...view, issue, blocked, send: mutation.mutate, busy };
}
