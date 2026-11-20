import type { EventLogResult, LoggedEvent } from "@miravo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { preloadRoute } from "@/lib/route-preload";
import { commandBlockedReason } from "@/lib/runtime-link";
import { EVENT_TYPE_FILTER_ITEMS } from "@/lib/select-display-items";
import { NAV_FORWARD } from "@/lib/transition-types";
import { useEngineStore } from "@/stores/engine-store";
import {
  buildEventsUrl,
  eventBadgeClass,
  eventBadgeVariant,
  formatEventDetail,
  formatWallClock,
  getAssetId,
  getContextLabel,
  isIntegrationEvent,
} from "./events-format";

const LIVE_REFRESH_INTERVAL_MS = 1_500;

function EventsPage() {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const searchTypeFilter = searchParams.get("type") ?? "all";
  const searchAssetFilter = searchParams.get("assetId") ?? "";
  const [typeFilter, setTypeFilter] = useState<string>(searchTypeFilter);
  const [assetFilter, setAssetFilter] = useState(searchAssetFilter);
  const [isLive, setIsLive] = useState(true);
  const connectionState = useEngineStore((s) => s.connectionState);
  const runtimeLinkOk = commandBlockedReason(connectionState) === null;
  const wsEventsLength = useEngineStore((s) => s.events.length);
  const pendingReconnectRefresh = useRef(false);
  const assets = useEngineStore((s) => s.assets);
  const transitionNavigate = useTransitionNavigate();

  const firstPageQuery = useQuery({
    queryKey: queryKeys.events(typeFilter, assetFilter),
    queryFn: () =>
      fetchJSON<EventLogResult>(buildEventsUrl(typeFilter, assetFilter, null), AdminRoutes.events),
    refetchInterval: isLive && runtimeLinkOk ? LIVE_REFRESH_INTERVAL_MS : false,
    staleTime: 5_000,
  });

  const [additionalPages, setAdditionalPages] = useState<EventLogResult[]>([]);
  const [isFetchingMore, setIsFetchingMore] = useState(false);
  const [fetchMoreError, setFetchMoreError] = useState<Error | null>(null);

  const filterKey = `${typeFilter}::${assetFilter}`;
  const prevFilterKey = useRef(filterKey);
  useEffect(() => {
    if (filterKey !== prevFilterKey.current) {
      prevFilterKey.current = filterKey;
      setAdditionalPages([]);
      setFetchMoreError(null);
      setHasSeenAnyEvent(false);
    }
  }, [filterKey]);

  useEffect(() => {
    setTypeFilter((current) => (current === searchTypeFilter ? current : searchTypeFilter));
  }, [searchTypeFilter]);

  useEffect(() => {
    setAssetFilter((current) => (current === searchAssetFilter ? current : searchAssetFilter));
  }, [searchAssetFilter]);

  const [hasSeenAnyEvent, setHasSeenAnyEvent] = useState(
    () => (firstPageQuery.data?.events.length ?? 0) > 0,
  );

  const allPages: readonly EventLogResult[] = firstPageQuery.data
    ? [firstPageQuery.data, ...additionalPages]
    : [];
  const events: readonly LoggedEvent[] = allPages
    .flatMap((p) => p.events)
    .filter((evt) => !isIntegrationEvent(evt));
  const lastPage = allPages[allPages.length - 1];
  const hasMore = lastPage?.hasMore ?? false;

  useEffect(() => {
    if (events.length > 0 && !hasSeenAnyEvent) {
      setHasSeenAnyEvent(true);
    }
  }, [events.length, hasSeenAnyEvent]);

  const prevWsLength = useRef(wsEventsLength);
  useEffect(() => {
    if (wsEventsLength === prevWsLength.current) return;
    prevWsLength.current = wsEventsLength;
    if (isLive && runtimeLinkOk) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.events(typeFilter, assetFilter),
      });
      pendingReconnectRefresh.current = false;
    } else if (isLive) {
      pendingReconnectRefresh.current = true;
    }
  }, [wsEventsLength, isLive, runtimeLinkOk, queryClient, typeFilter, assetFilter]);

  useEffect(() => {
    if (!isLive || !runtimeLinkOk || !pendingReconnectRefresh.current) return;
    pendingReconnectRefresh.current = false;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.events(typeFilter, assetFilter),
    });
  }, [isLive, runtimeLinkOk, queryClient, typeFilter, assetFilter]);

  const [instSearch, setInstSearch] = useState("");
  const filteredAssets = useMemo(
    () =>
      instSearch
        ? assets.filter((i) => i.id.toLowerCase().includes(instSearch.toLowerCase()))
        : assets,
    [assets, instSearch],
  );

  const isInitialLoading =
    firstPageQuery.isPending && !firstPageQuery.data && !firstPageQuery.isError;
  const isLiveWarmup = isLive && !isInitialLoading && !hasSeenAnyEvent && events.length === 0;
  const error = firstPageQuery.error ?? fetchMoreError;
  const isInitialError = firstPageQuery.isError && !firstPageQuery.data;

  const handleRetry = useCallback(() => {
    void firstPageQuery.refetch();
  }, [firstPageQuery]);

  const fetchNextPage = async () => {
    if (!lastPage?.nextCursor) return;
    setIsFetchingMore(true);
    setFetchMoreError(null);
    try {
      const result = await fetchJSON<EventLogResult>(
        buildEventsUrl(typeFilter, assetFilter, lastPage.nextCursor),
        AdminRoutes.events,
      );
      setAdditionalPages((prev) => [...prev, result]);
    } catch (err: unknown) {
      setFetchMoreError(
        err instanceof Error ? err : new Error(getErrorMessage(err, "Failed to fetch events.")),
      );
    } finally {
      setIsFetchingMore(false);
    }
  };

  if (isInitialError) {
    return (
      <ConsoleFaultShell className="min-h-full">
        <div className="flex min-h-[40vh] flex-col items-center justify-center p-6 sm:p-12">
          <div className="w-full max-w-md">
            <QueryFetchError
              message={getErrorMessage(error, "Failed to fetch events.")}
              onRetry={handleRetry}
              isRetrying={firstPageQuery.isFetching}
            />
          </div>
        </div>
      </ConsoleFaultShell>
    );
  }

  const today = new Date();

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      {error && events.length > 0 ? (
        <QueryFetchError
          message={`${getErrorMessage(error, "Failed to fetch events.")} Showing cached events.`}
          onRetry={handleRetry}
          isRetrying={firstPageQuery.isFetching}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
        <div className="min-w-0 flex flex-col gap-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Event Log</h1>
          <p className="text-sm text-muted-foreground">Real-time event stream from the engine.</p>
          {isLive && !runtimeLinkOk ? (
            <p className="text-xs text-warning" role="status">
              Live refresh pauses until the Miravo link is live again.
            </p>
          ) : null}
        </div>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:flex-nowrap sm:items-center sm:gap-2 lg:w-auto lg:max-w-full">
          <button
            type="button"
            onClick={() => setIsLive((v) => !v)}
            className="flex h-7 shrink-0 items-center self-start overflow-hidden rounded-[var(--miravo-radius-tight)] border border-border/40 px-2 py-1 text-xs transition-colors hover:bg-muted sm:self-auto"
          >
            <AnimatePresence mode="wait" initial={false}>
              {isLive ? (
                <motion.span
                  key="live"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 6 }}
                  transition={{ type: "spring", stiffness: 500, damping: 35 }}
                  className="flex items-center gap-1.5"
                >
                  <span className="size-1.5 animate-pulse rounded-full bg-success" />
                  <span className="font-medium text-success">LIVE</span>
                </motion.span>
              ) : (
                <motion.span
                  key="paused"
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 6 }}
                  transition={{ type: "spring", stiffness: 500, damping: 35 }}
                  className="flex items-center gap-1.5"
                >
                  <span className="size-1.5 rounded-full bg-muted-foreground" />
                  <span className="text-muted-foreground">Paused</span>
                </motion.span>
              )}
            </AnimatePresence>
          </button>
          <div className="min-w-0 flex-1 lg:w-48 lg:flex-none">
            <Combobox
              value={assetFilter || null}
              onValueChange={(v) => {
                setAssetFilter(v ?? "");
              }}
              onInputValueChange={setInstSearch}
            >
              <ComboboxInput
                placeholder="All assets"
                className="h-8 w-full min-w-0"
                showClear={!!assetFilter}
              />
              <ComboboxContent>
                <ComboboxList>
                  {filteredAssets.map((i) => (
                    <ComboboxItem key={i.id} value={i.id}>
                      <span className="font-mono">{i.id}</span>
                    </ComboboxItem>
                  ))}
                  {filteredAssets.length === 0 && (
                    <p className="py-2 text-center text-xs text-muted-foreground">
                      No assets found
                    </p>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
          <div className="min-w-0 flex-1 lg:w-48 lg:flex-none">
            <Select
              value={typeFilter}
              onValueChange={(v) => {
                setTypeFilter(v ?? "all");
              }}
              items={EVENT_TYPE_FILTER_ITEMS}
            >
              <SelectTrigger className="w-full min-w-0 lg:w-48" aria-label="Event type filter">
                <SelectValue placeholder="Filter by type" />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectItem value="all">All events</SelectItem>
                <SelectItem value="fault:triggered">Fault Triggered</SelectItem>
                <SelectItem value="fault:cleared">Fault Cleared</SelectItem>
                <SelectItem value="lifecycle:changed">Lifecycle Changed</SelectItem>
                <SelectItem value="asset:maintenance">Maintenance</SelectItem>
                <SelectItem value="asset:created">Asset Created</SelectItem>
                <SelectItem value="asset:removed">Asset Removed</SelectItem>
                <SelectItem value="engine:state-changed">Engine State</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <Card className="min-w-0 py-0">
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-12 sm:table-cell">#</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Context</TableHead>
                <TableHead>Details</TableHead>
                <TableHead className="hidden text-right md:table-cell">Cycle #</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Wall Clock</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((evt) => {
                const instId = getAssetId(evt);
                const contextLabel = getContextLabel(evt);
                return (
                  <TableRow
                    key={evt.id}
                    className={instId ? "transition-colors" : ""}
                    onMouseEnter={instId ? () => preloadRoute(`/asset/${instId}`) : undefined}
                  >
                    <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">
                      {evt.id}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={eventBadgeVariant(evt.type)}
                        className={`text-xs ${eventBadgeClass(evt.type)}`}
                      >
                        {evt.type}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {instId ? (
                        <button
                          type="button"
                          className="rounded-[var(--miravo-radius-tight)] text-left text-primary outline-none underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                          onFocus={() => preloadRoute(`/asset/${instId}`)}
                          onClick={() =>
                            transitionNavigate(`/asset/${instId}`, {
                              transitionType: NAV_FORWARD,
                            })
                          }
                        >
                          {contextLabel ?? instId}
                        </button>
                      ) : (
                        (contextLabel ?? "—")
                      )}
                    </TableCell>
                    <TableCell className="max-w-xs truncate font-mono text-xs">
                      {formatEventDetail(evt) || (
                        <span className="text-muted-foreground">&mdash;</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-right font-mono text-xs md:table-cell">
                      {evt.tick}
                    </TableCell>
                    <TableCell className="hidden text-right text-xs text-muted-foreground sm:table-cell">
                      {formatWallClock(evt.timestamp, today)}
                    </TableCell>
                  </TableRow>
                );
              })}
              {!isInitialLoading && events.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {isLiveWarmup ? "Listening for events…" : "No events"}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {hasMore && (
        <div className="flex justify-center border-t border-border/40 pt-4">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingMore}
          >
            Load older events
          </Button>
        </div>
      )}
    </div>
  );
}

export { EventsPage };
