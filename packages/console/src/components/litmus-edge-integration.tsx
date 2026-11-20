import { useQuery } from "@tanstack/react-query";
import { ActivityIcon, BookOpenIcon, ServerIcon, SettingsIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { PANEL_FOOTER_LINK_CLASS, PillLabel, StatusPill } from "@/components/console-panel";
import { LitmusEdgeDeployments } from "@/components/litmus-edge-deployments";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Skeleton } from "@/components/ui/skeleton";
import { useIntegrationStream } from "@/hooks/use-integration-stream";
import { MIRAVO_DOCS_URL } from "@/lib/docs";
import { countEdgeCells, useEdgeCells } from "@/lib/factory-edge-status";
import { formatRelativeTime } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { fetchTargets, type IntegrationOperationRecord } from "@/lib/integration-api";
import { queryKeys } from "@/lib/query-keys";
import { IntegrationOperationStreamPanel } from "@/pages/integrations-operation-stream-panel";

function IntegrationHeader({
  targetCount,
  applied,
  failed,
  lastOp,
}: {
  readonly targetCount: number;
  readonly applied: number;
  readonly failed: number;
  readonly lastOp: IntegrationOperationRecord | undefined;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <div
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] border border-border/60 bg-background/70 text-primary"
        >
          <ServerIcon className="size-4" />
        </div>
        <div className="min-w-0">
          <h2 className="font-heading text-lg font-semibold tracking-tight">Litmus Edge</h2>
          <p className="mt-0.5 max-w-2xl text-pretty text-xs text-muted-foreground">
            Send running templates and assets to Litmus Edge devices: devices, tags and flows. Each
            change is planned before it runs, and clean up removes only what Miravo created.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone={targetCount > 0 ? "live" : "off"}>
          <span className="mr-1.5 font-mono font-semibold tabular-nums text-foreground">
            {targetCount}
          </span>
          <PillLabel>{targetCount === 1 ? "target" : "targets"}</PillLabel>
        </StatusPill>
        <StatusPill tone={applied > 0 ? "live" : "off"}>
          <span className="mr-1.5 font-mono font-semibold tabular-nums text-foreground">
            {applied}
          </span>
          <PillLabel>applied</PillLabel>
        </StatusPill>
        {failed > 0 ? (
          <StatusPill tone="fault">
            <span className="mr-1.5 font-mono font-semibold tabular-nums text-destructive">
              {failed}
            </span>
            <PillLabel>failed</PillLabel>
          </StatusPill>
        ) : null}
        {lastOp ? (
          <span className="font-mono text-[11px] text-muted-foreground">
            last run {formatRelativeTime(lastOp.completedAt)}
          </span>
        ) : null}
        <span aria-hidden className="h-3 w-px bg-border/60" />
        <Link
          to="/integrations"
          className={PANEL_FOOTER_LINK_CLASS + " text-xs text-muted-foreground"}
        >
          <SettingsIcon className="size-3" aria-hidden />
          Manage targets
        </Link>
        <Link
          to="/integrations?tab=activity"
          className={PANEL_FOOTER_LINK_CLASS + " text-xs text-muted-foreground"}
        >
          <ActivityIcon className="size-3" aria-hidden />
          Activity
        </Link>
        <a
          href={`${MIRAVO_DOCS_URL}/integrations/litmus-edge`}
          target="_blank"
          rel="noopener noreferrer"
          className={PANEL_FOOTER_LINK_CLASS + " text-xs text-muted-foreground"}
        >
          <BookOpenIcon className="size-3" aria-hidden />
          Docs
        </a>
      </div>
    </header>
  );
}

function LitmusEdgeIntegration() {
  const stream = useIntegrationStream();
  const targetsQuery = useQuery({
    queryKey: queryKeys.integrations.targets(),
    queryFn: () => fetchTargets(),
  });
  const { query: cellsQuery, cells } = useEdgeCells();

  const targets = targetsQuery.data;
  const operations = cellsQuery.data?.operations;
  if (!targets || !operations) {
    const error = targetsQuery.error ?? cellsQuery.error;
    if (!error) return <Skeleton className="h-64 w-full" />;
    return (
      <QueryFetchError
        message={getErrorMessage(error, "Could not load Litmus Edge status.")}
        onRetry={() => {
          void targetsQuery.refetch();
          void cellsQuery.refetch();
        }}
        isRetrying={targetsQuery.isFetching || cellsQuery.isFetching}
      />
    );
  }

  const { applied, failed } = countEdgeCells(cells);
  const lastOp = operations[0];
  return (
    <div className="flex flex-col gap-5">
      <IntegrationHeader
        targetCount={targets.length}
        applied={applied}
        failed={failed}
        lastOp={lastOp}
      />
      <LitmusEdgeDeployments targets={targets} cells={cells} stream={stream} />
      {stream.operation || stream.status === "running" ? (
        <IntegrationOperationStreamPanel stream={stream} onReset={stream.reset} />
      ) : null}
    </div>
  );
}

export { LitmusEdgeIntegration };
