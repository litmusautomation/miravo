import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  ActivityIcon,
  CheckCircle2Icon,
  Clock3Icon,
  ServerIcon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import {
  fetchIntegrationOperations,
  fetchTargets,
  type IntegrationOperationRecord,
} from "@/lib/integration-api";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { IntegrationsOperationsTrail } from "./integrations-operations-trail";
import { TargetsTab } from "./integrations-targets-tab";

const OPERATIONS_PAGE_SIZE = 25;

function MiniStatusIcon({ status }: { readonly status: IntegrationOperationRecord["status"] }) {
  switch (status) {
    case "success":
      return <CheckCircle2Icon className="size-3 text-success" />;
    case "partial":
    case "blocked":
      return <TriangleAlertIcon className="size-3 text-warning" />;
    case "noop":
      return <Clock3Icon className="size-3 text-muted-foreground" />;
    case "failed":
      return <XCircleIcon className="size-3 text-destructive" />;
  }
}

function StatusSummaryStrip({
  targetCount,
  opCount,
  lastOp,
}: {
  readonly targetCount: number;
  readonly opCount: number;
  readonly lastOp: IntegrationOperationRecord | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-1.5">
        <ServerIcon className="size-3" />
        <span className="font-mono">{targetCount}</span> target{targetCount !== 1 ? "s" : ""}
      </span>
      <span className="hidden h-3 w-px bg-border/40 sm:inline-block" />
      <span className="flex items-center gap-1">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={opCount}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ type: "spring", stiffness: 500, damping: 35 }}
            className="font-mono tabular-nums"
          >
            {opCount}
          </motion.span>
        </AnimatePresence>{" "}
        operation{opCount !== 1 ? "s" : ""}
      </span>
      {lastOp && (
        <>
          <span className="hidden h-3 w-px bg-border/40 sm:inline-block" />
          <span className="flex items-center gap-1.5">
            <MiniStatusIcon status={lastOp.status} />
            <span>
              {lastOp.operationType === "apply" ? "Applied" : "Cleaned"}{" "}
              <time
                dateTime={new Date(lastOp.completedAt).toISOString()}
                title={formatAbsoluteTime(lastOp.completedAt)}
              >
                {formatRelativeTime(lastOp.completedAt)}
              </time>
            </span>
          </span>
        </>
      )}
    </div>
  );
}

function IntegrationsPage() {
  const targetsQuery = useQuery({
    queryKey: queryKeys.integrations.targets(),
    queryFn: () => fetchTargets(),
  });
  const targets = targetsQuery.data ?? [];
  const operationsQuery = useInfiniteQuery({
    queryKey: queryKeys.integrations.operationsList(),
    queryFn: ({ pageParam }) =>
      fetchIntegrationOperations({ limit: OPERATIONS_PAGE_SIZE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.hasMore && lastPage.operations.length > 0
        ? lastPageParam + OPERATIONS_PAGE_SIZE
        : undefined,
  });

  const operations: readonly IntegrationOperationRecord[] = useMemo(
    () => operationsQuery.data?.pages.flatMap((p) => p.operations) ?? [],
    [operationsQuery.data],
  );
  const operationsTotal = operationsQuery.data?.pages[0]?.total ?? 0;

  const lastOpByTarget = useMemo(() => {
    const map = new Map<string, IntegrationOperationRecord>();
    for (const op of operations) {
      if (!map.has(op.targetId)) {
        map.set(op.targetId, op);
      }
    }
    return map;
  }, [operations]);

  const [activeTab, setActiveTab] = useQueryState(
    "tab",
    parseAsStringLiteral(["targets", "activity"] as const).withDefault("targets"),
  );

  return (
    <div className="mx-auto flex h-full w-full min-w-0 max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      <div className="flex shrink-0 flex-col gap-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">Integrations</h1>
        <p className="text-sm text-muted-foreground">
          Connect Litmus Edge targets here and review activity. Apply and clean up from the{" "}
          <Link to="/?tab=integrations" className="text-foreground underline underline-offset-2">
            Factory page
          </Link>
          .
        </p>
        <StatusSummaryStrip
          targetCount={targets.length}
          opCount={operationsTotal}
          lastOp={operations[0]}
        />
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          void setActiveTab(value as "targets" | "activity");
        }}
        className="flex-1 min-h-0"
      >
        <div className="shrink-0 overflow-x-auto">
          <TabsList variant="line" className="h-10! gap-0.5 min-w-max">
            <TabsTrigger value="targets" className="gap-1.5 px-3 text-sm">
              <ServerIcon className="size-3.5 shrink-0" />
              Targets
            </TabsTrigger>
            <TabsTrigger value="activity" className="gap-1.5 px-3 text-sm">
              <ActivityIcon className="size-3.5 shrink-0" />
              Activity
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="targets" className="flex-1 py-2">
          <motion.div
            key="targets"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            {targetsQuery.isError && targetsQuery.data === undefined ? (
              <QueryFetchError
                message={getErrorMessage(targetsQuery.error, "Failed to load targets.")}
                onRetry={() => void targetsQuery.refetch()}
                isRetrying={targetsQuery.isFetching && !targetsQuery.isPending}
              />
            ) : (
              <TargetsTab
                targets={targets}
                onMutate={() => void targetsQuery.refetch()}
                lastOpByTarget={lastOpByTarget}
              />
            )}
          </motion.div>
        </TabsContent>

        <TabsContent value="activity" className="flex flex-col flex-1 min-h-0 py-2">
          <motion.div
            key="activity"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="flex flex-col flex-1 min-h-0"
          >
            <IntegrationsOperationsTrail
              operations={operations}
              totalKnown={operationsTotal}
              isLoading={operationsQuery.isPending && !operationsQuery.data}
              error={operationsQuery.error}
              onRefresh={() =>
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.integrations.operationsList(),
                })
              }
              hasNextPage={operationsQuery.hasNextPage}
              isFetchingNextPage={operationsQuery.isFetchingNextPage}
              loadMoreError={
                operationsQuery.isFetchNextPageError && operationsQuery.error instanceof Error
                  ? operationsQuery.error
                  : null
              }
              onRetryLoadMore={() => void operationsQuery.fetchNextPage()}
              onLoadMore={() => void operationsQuery.fetchNextPage()}
            />
          </motion.div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export { IntegrationsPage };
