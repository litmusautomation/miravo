import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { requestReconnect } from "@/lib/ws-controller";
import { type RuntimeConnectionState, useEngineStore } from "@/stores/engine-store";

/** Delay before acknowledging a disconnect in the UI — absorbs normal micro-blips. */
const STALE_BANNER_GRACE_MS = 3_000;
/** Escalation threshold: the banner goes from warning to destructive after this long. */
const SEVERE_THRESHOLD_MS = 30_000;

const DEGRADED_STATES: readonly RuntimeConnectionState[] = ["reconnecting", "resyncing"];

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return rem === 0 ? `${minutes}m` : `${minutes}m ${rem}s`;
}

function isDegraded(state: RuntimeConnectionState): boolean {
  return DEGRADED_STATES.includes(state);
}

function StaleRuntimeBanner() {
  const { connectionState, connectionStateSince } = useEngineStore(
    useShallow((s) => ({
      connectionState: s.connectionState,
      connectionStateSince: s.connectionStateSince,
    })),
  );

  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const degraded = connectionState === "booting" || isDegraded(connectionState);

  useEffect(() => {
    if (!degraded) return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [degraded]);

  if (!degraded) return null;

  const since =
    connectionState === "booting"
      ? Math.max(mountedAt, connectionStateSince)
      : connectionStateSince;
  const elapsedMs = now - since;
  if (elapsedMs < STALE_BANNER_GRACE_MS) return null;

  const severe = elapsedMs >= SEVERE_THRESHOLD_MS;
  const isResync = connectionState === "resyncing";
  const message =
    connectionState === "booting"
      ? "Waiting for Miravo connection"
      : isResync
        ? "Re-syncing with Miravo"
        : `Reconnecting — link dropped ${formatElapsed(elapsedMs)} ago`;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(
        "flex w-full items-center gap-3 border-b px-4 py-2 text-[11px] sm:px-6",
        severe ? "border-destructive/35 bg-destructive/10" : "border-warning/35 bg-warning/10",
      )}
    >
      <span aria-hidden className="relative flex size-2 shrink-0 items-center justify-center">
        <span
          className={cn(
            "absolute inline-flex h-full w-full animate-ping rounded-full opacity-70",
            severe ? "bg-destructive" : "bg-warning",
          )}
        />
        <span
          className={cn(
            "relative inline-flex size-2 rounded-full",
            severe ? "bg-destructive" : "bg-warning",
          )}
        />
      </span>
      <span className={cn("flex-1 font-medium", severe ? "text-destructive" : "text-warning")}>
        {message}
      </span>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-6 gap-1.5 px-2 text-[11px] font-medium"
        onClick={() => requestReconnect()}
      >
        <RefreshCw aria-hidden className="size-3" />
        Retry
      </Button>
    </div>
  );
}

export { isDegraded, StaleRuntimeBanner };
