import type { EventLogResult, LoggedEvent } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { buttonVariants } from "@/components/ui/button";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { formatSnakeCase } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import {
  buildEventsUrl,
  formatEventDetail,
  formatWallClock,
  getAssetId,
  isIntegrationEvent,
} from "@/pages/events-format";
import { PanelError } from "./status-kit";

const REFRESH_MS = 3_000;

function toneOf(evt: LoggedEvent): string {
  if (evt.type === "fault:triggered") return "bg-destructive";
  if (evt.type === "fault:cleared") return "bg-success";
  return "bg-muted-foreground/50";
}

function ActivityPanel({
  assetIds,
  nameOf,
  onSelect,
}: {
  readonly assetIds: ReadonlySet<string>;
  readonly nameOf: (assetId: string) => string;
  readonly onSelect: (assetId: string) => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.events("all", ""),
    queryFn: () => fetchJSON<EventLogResult>(buildEventsUrl("all", "", null), AdminRoutes.events),
    refetchInterval: REFRESH_MS,
  });
  const today = new Date();
  const events = (query.data?.events ?? []).filter((evt) => {
    if (isIntegrationEvent(evt)) return false;
    const id = getAssetId(evt);
    return id === undefined || assetIds.has(id);
  });

  return (
    <div className="flex flex-col">
      {query.isError ? (
        <PanelError
          title={query.data ? "Events may be out of date" : "Couldn't load events"}
          message={getErrorMessage(query.error, "The events request failed.")}
          onRetry={() => void query.refetch()}
          isRetrying={query.isFetching}
        />
      ) : null}
      {events.length === 0 ? (
        query.isError ? null : (
          <p className="px-4 py-6 text-xs text-muted-foreground">
            {query.isPending ? "Loading events…" : "No events yet. Inject a fault to see one here."}
          </p>
        )
      ) : (
        <ol className="flex flex-col px-2 py-2">
          {events.map((evt) => {
            const id = getAssetId(evt);
            const detail = formatEventDetail(evt);
            return (
              <li key={evt.id}>
                <button
                  type="button"
                  disabled={!id}
                  onClick={() => id && onSelect(id)}
                  className="flex w-full items-start gap-2.5 rounded-[var(--miravo-radius-tight)] px-2 py-2 text-left outline-none transition-colors enabled:hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", toneOf(evt))} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-xs">
                      <span className="text-foreground">{id ? nameOf(id) : "Engine"}</span>
                      <span className="text-muted-foreground">
                        {" "}
                        {formatSnakeCase(evt.type.replace(/[:-]/g, "_"))}
                      </span>
                    </span>
                    {detail ? (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {detail}
                      </span>
                    ) : null}
                  </span>
                  <time className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                    {formatWallClock(evt.timestamp, today)}
                  </time>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="border-t border-border/50 px-4 py-3">
        <Link
          to="/events"
          className={buttonVariants({ size: "sm", variant: "ghost", className: "-ml-2 gap-1" })}
        >
          All events
          <ArrowUpRightIcon className="size-3.5" aria-hidden />
        </Link>
      </div>
    </div>
  );
}

export { ActivityPanel };
