import {
  CheckCircle2Icon,
  ChevronDownIcon,
  Clock3Icon,
  InfoIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatAbsoluteTime, formatKebabCase, formatRelativeTime } from "@/lib/format";
import type {
  IntegrationOperationActionCounts,
  IntegrationOperationRecord,
} from "@/lib/integration-api";
import { cn } from "@/lib/utils";
import { IntegrationsOperationLogEmptyPlaceholder } from "./integrations-operation-log-empty-placeholder";

interface IntegrationsOperationsTrailProps {
  readonly operations: readonly IntegrationOperationRecord[];
  readonly totalKnown?: number | undefined;
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly onRefresh: () => void;
  readonly hasNextPage?: boolean | undefined;
  readonly isFetchingNextPage?: boolean | undefined;
  readonly loadMoreError?: Error | null | undefined;
  readonly onRetryLoadMore?: (() => void) | undefined;
  readonly onLoadMore?: (() => void) | undefined;
}

function dayLabel(timestamp: number): string {
  const d = new Date(timestamp);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

interface DayGroup {
  label: string;
  ops: readonly IntegrationOperationRecord[];
}

function groupByDay(operations: readonly IntegrationOperationRecord[]): DayGroup[] {
  const map = new Map<string, IntegrationOperationRecord[]>();
  for (const op of operations) {
    const key = new Date(op.completedAt).toDateString();
    const bucket = map.get(key);
    if (bucket) {
      bucket.push(op);
    } else {
      map.set(key, [op]);
    }
  }
  return Array.from(map.entries()).map(([, ops]) => ({
    label: dayLabel(ops[0]?.completedAt ?? Date.now()),
    ops,
  }));
}

type BreakdownPhaseKey = "device" | "model" | "asset" | "param-sync";

interface BreakdownRow {
  readonly key: BreakdownPhaseKey;
  readonly title: string;
  readonly subtitle: string;
  readonly counts: IntegrationOperationActionCounts;
}

/** Tooltip copy — must match `le-apply` / `le-cleanup` progress counting. */
function rowTooltip(key: BreakdownPhaseKey, op: IntegrationOperationRecord): string {
  if (key === "device") {
    return op.operationType === "apply"
      ? "Tag/register writes per device step—not a device count."
      : "One count per device removed from DeviceHub.";
  }
  if (key === "model") {
    return "One count per model in this run.";
  }
  if (key === "asset") {
    return "One count per asset in this run.";
  }
  return "Sets the device parameter to the bound DeviceHub device.";
}

const SCOPE_LABELS: Record<string, string> = {
  devices: "Devices",
  models: "DT models",
  assets: "Digital Twin instances",
};

const ACTION_CHIP: Record<"create" | "update" | "replace" | "delete" | "noop" | "failed", string> =
  {
    create:
      "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-success/35 bg-success/12 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-success",
    update:
      "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-primary/35 bg-primary/12 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-primary",
    replace:
      "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-chart-2/35 bg-chart-2/12 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-chart-2",
    delete:
      "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-destructive/35 bg-destructive/12 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-destructive",
    noop: "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-border/55 bg-muted/55 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-foreground/78",
    failed:
      "inline-flex items-center rounded-[var(--miravo-radius-tight)] border border-destructive/40 bg-destructive/18 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-destructive",
  };

function nonZeroRows(op: IntegrationOperationRecord): readonly BreakdownRow[] {
  const all: BreakdownRow[] = [
    {
      key: "device",
      title: "DeviceHub — protocol tags",
      subtitle: rowTooltip("device", op),
      counts: op.resourceCounts.device,
    },
    {
      key: "model",
      title: "Digital Twin models",
      subtitle: rowTooltip("model", op),
      counts: op.resourceCounts.model,
    },
    {
      key: "asset",
      title: "Assets",
      subtitle: rowTooltip("asset", op),
      counts: op.resourceCounts.asset,
    },
    {
      key: "param-sync",
      title: "Parameter sync",
      subtitle: rowTooltip("param-sync", op),
      counts: op.resourceCounts["param-sync"],
    },
  ];
  return all.filter((r) => r.counts.total > 0 || r.counts.failed > 0);
}

function formatScopeLine(scope: readonly string[]): string {
  if (scope.length === 0) return "Default (devices, models, assets)";
  return scope.map((s) => SCOPE_LABELS[s] ?? s).join(" · ");
}

function operationSubject(op: IntegrationOperationRecord): string {
  return op.templateId ?? op.assetId ?? "";
}

function formatActionChipLabel(
  phase: BreakdownPhaseKey,
  action: "create" | "update" | "replace" | "delete" | "noop",
  n: number,
): string {
  if (phase === "device") {
    switch (action) {
      case "create":
        return `+${n} tags (new device)`;
      case "update":
        return `${n} tags rewritten`;
      case "replace":
        return `↻${n} tags (device replaced)`;
      case "delete":
        return `−${n} removed`;
      case "noop":
        return `=${n} unchanged`;
    }
  }
  switch (action) {
    case "create":
      return `+${n} created`;
    case "update":
      return `${n} updated`;
    case "replace":
      return `↻${n} replaced`;
    case "delete":
      return `−${n} removed`;
    case "noop":
      return `=${n} unchanged`;
  }
}

function ActionChips({ row }: { readonly row: BreakdownRow }) {
  const { key, counts } = row;
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {counts.create > 0 && (
        <span className={ACTION_CHIP.create}>
          {formatActionChipLabel(key, "create", counts.create)}
        </span>
      )}
      {counts.update > 0 && (
        <span className={ACTION_CHIP.update}>
          {formatActionChipLabel(key, "update", counts.update)}
        </span>
      )}
      {counts.replace > 0 && (
        <span className={ACTION_CHIP.replace}>
          {formatActionChipLabel(key, "replace", counts.replace)}
        </span>
      )}
      {counts.delete > 0 && (
        <span className={ACTION_CHIP.delete}>
          {formatActionChipLabel(key, "delete", counts.delete)}
        </span>
      )}
      {counts.noop > 0 && (
        <span className={ACTION_CHIP.noop}>{formatActionChipLabel(key, "noop", counts.noop)}</span>
      )}
      {counts.failed > 0 && <span className={ACTION_CHIP.failed}>{`${counts.failed} failed`}</span>}
    </div>
  );
}

function countNoopResources(op: IntegrationOperationRecord): number {
  return (
    op.resourceCounts.device.noop +
    op.resourceCounts.model.noop +
    op.resourceCounts.asset.noop +
    op.resourceCounts["param-sync"].noop
  );
}

function OperationContextBlock({ op }: { readonly op: IntegrationOperationRecord }) {
  const noopCount = countNoopResources(op);

  return (
    <div className="rounded-[var(--miravo-radius-tight)] border border-border/50 bg-muted/25 px-3 py-2.5">
      <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-foreground/72">
        Run context
      </p>
      <dl className="mt-2 grid grid-cols-[minmax(0,7.5rem)_1fr] gap-x-3 gap-y-1.5 text-xs sm:grid-cols-[9rem_1fr]">
        <dt className="text-foreground/70">Operation</dt>
        <dd className="font-medium capitalize text-foreground">{op.operationType}</dd>
        <dt className="text-foreground/70">Factory</dt>
        <dd className="font-mono text-[11px] text-foreground">{op.factoryName}</dd>
        <dt className="text-foreground/70">{op.assetId !== undefined ? "Asset" : "Template"}</dt>
        <dd className="font-mono text-[11px] text-foreground">{operationSubject(op)}</dd>
        <dt className="text-foreground/70">Target host</dt>
        <dd className="break-all font-mono text-[11px] text-foreground">{op.hostname}</dd>
        <dt className="text-foreground/70">Scope</dt>
        <dd className="text-foreground">{formatScopeLine(op.scope)}</dd>
        <dt className="text-foreground/70">Duration</dt>
        <dd className="tabular-nums text-foreground">{(op.durationMs / 1000).toFixed(1)}s</dd>
        <dt className="text-foreground/70">Outcome</dt>
        <dd className="text-foreground">
          <span className="tabular-nums">{op.successCount}</span> steps succeeded
          {noopCount > 0 && (
            <span className="text-foreground/72">
              {" "}
              · <span className="tabular-nums">{noopCount}</span> unchanged
            </span>
          )}
          {op.failedCount > 0 && (
            <span className="text-destructive">
              {" "}
              · <span className="tabular-nums">{op.failedCount}</span> failed
            </span>
          )}
          {op.blockedCount > 0 && (
            <span className="text-warning">
              {" "}
              · <span className="tabular-nums">{op.blockedCount}</span> blocked in plan
            </span>
          )}
        </dd>
      </dl>
    </div>
  );
}

function StatusIcon({ status }: { readonly status: IntegrationOperationRecord["status"] }) {
  switch (status) {
    case "success":
      return <CheckCircle2Icon className="mt-px size-4 shrink-0 text-success" />;
    case "failed":
      return <XCircleIcon className="mt-px size-4 shrink-0 text-destructive" />;
    case "partial":
    case "blocked":
      return <TriangleAlertIcon className="mt-px size-4 shrink-0 text-warning" />;
    case "noop":
      return <Clock3Icon className="mt-px size-4 shrink-0 text-foreground/55" />;
  }
}

function buildSummary(op: IntegrationOperationRecord): string {
  const verb = op.operationType === "apply" ? "Applied" : "Cleaned up";
  const duration = `${(op.durationMs / 1000).toFixed(1)}s`;
  const parts: string[] = [];
  if (op.successCount > 0) parts.push(`${op.successCount} resources`);
  const noopCount = countNoopResources(op);
  if (noopCount > 0) parts.push(`${noopCount} unchanged`);
  if (op.failedCount > 0) parts.push(`${op.failedCount} failed`);
  if (op.blockedCount > 0) parts.push(`${op.blockedCount} blocked`);
  if (parts.length === 0) return `${verb} · no changes · ${duration}`;
  return `${verb} · ${parts.join(", ")} · ${duration}`;
}

function emptyResourceBreakdownMessage(op: IntegrationOperationRecord): string {
  const cleanupNoop =
    op.operationType === "cleanup" &&
    op.successCount === 0 &&
    op.failedCount === 0 &&
    op.blockedCount === 0;
  if (cleanupNoop) {
    return "No Miravo-managed resources were found to clean up.";
  }

  if (op.failedCount > 0 && op.blockedCount > 0) {
    return "No per-phase counts — failures and blocked plan entries.";
  }
  if (op.failedCount > 0) {
    return "No per-phase counts — run failed.";
  }
  if (op.blockedCount > 0) {
    return "No per-phase counts — blocked plan entries.";
  }
  if (countNoopResources(op) > 0) {
    return "No resources were mutated. Existing managed resources already matched the desired state.";
  }

  return "No per-phase counts recorded.";
}

function ResourceBreakdown({ op }: { readonly op: IntegrationOperationRecord }) {
  const rows = nonZeroRows(op);

  if (rows.length === 0) {
    return <p className="py-1 text-sm text-foreground/75">{emptyResourceBreakdownMessage(op)}</p>;
  }

  return (
    <div className="space-y-3 pt-1">
      <div className="flex flex-col divide-y divide-border/45 rounded-[var(--miravo-radius-tight)] border border-border/50">
        {rows.map((row) => (
          <div
            key={row.key}
            className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:gap-4"
          >
            <div className="min-w-0 shrink-0 sm:w-[11.5rem]">
              <div className="flex items-center gap-1">
                <span className="text-xs font-medium leading-snug text-foreground">
                  {row.title}
                </span>
                <Tooltip>
                  <TooltipTrigger
                    type="button"
                    className="inline-flex shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] p-0.5 text-foreground/60 hover:bg-muted/50 hover:text-foreground"
                    aria-label={`About ${row.title}`}
                  >
                    <InfoIcon className="size-3.5" aria-hidden />
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-xs text-left">
                    {row.subtitle}
                  </TooltipContent>
                </Tooltip>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-foreground/72 sm:hidden">
                {row.subtitle}
              </p>
            </div>
            <ActionChips row={row} />
          </div>
        ))}
      </div>

      {op.blockedCount > 0 && (
        <p className="rounded-[var(--miravo-radius-tight)] border border-warning/20 bg-warning/5 px-2.5 py-1.5 text-[11px] text-warning">
          <span className="font-medium">{op.blockedCount}</span> plan entries were blocked
          (skipped). Open a <span className="font-medium">deploy preview</span> before running to
          see block reasons.
        </p>
      )}
    </div>
  );
}

function LogRow({ operation }: { readonly operation: IntegrationOperationRecord }) {
  const [open, setOpen] = useState(false);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] border border-border/55",
        "transition-colors duration-150",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex w-full items-start gap-3 p-3.5 text-left",
          "transition-colors duration-100",
          "hover:bg-muted/25",
          open && "bg-muted/18",
        )}
      >
        <StatusIcon status={operation.status} />

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-start justify-between gap-4">
            <p className="min-w-0 truncate text-sm">
              <span className="font-medium text-foreground">
                {formatKebabCase(operationSubject(operation))}
              </span>
              <span className="mx-1.5 text-foreground/50">→</span>
              <span className="text-foreground/82">{operation.targetLabel}</span>
            </p>
            <time
              dateTime={new Date(operation.completedAt).toISOString()}
              title={formatAbsoluteTime(operation.completedAt)}
              className="shrink-0 text-xs text-foreground/75"
            >
              {formatRelativeTime(operation.completedAt)}
            </time>
          </div>

          <p className="text-xs text-foreground/78">{buildSummary(operation)}</p>
          {(operation.failedCount > 0 || operation.status === "failed") && (
            <p className="text-[11px] leading-snug text-foreground/72">
              {operation.error ?? "The operation ended with an error."}
            </p>
          )}
        </div>

        <ChevronDownIcon
          className={cn(
            "mt-0.5 size-3.5 shrink-0 text-foreground/55 transition-transform duration-150",
            open && "rotate-180",
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="space-y-3 border-t border-border/45 px-4 pb-3 pt-3">
              <OperationContextBlock op={operation} />
              {operation.error && (
                <div className="relative rounded-[var(--miravo-radius-tight)] border border-destructive/40 bg-destructive/15 px-3 py-2 pr-10 text-xs font-medium">
                  <div className="absolute top-1.5 right-1.5 z-10">
                    <CopyButton
                      value={operation.error}
                      label="Copy error"
                      className="text-destructive hover:bg-destructive/25 hover:text-foreground"
                    />
                  </div>
                  <p className="whitespace-normal break-words text-destructive [overflow-wrap:anywhere]">
                    {operation.error}
                  </p>
                </div>
              )}
              <ResourceBreakdown op={operation} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DateSeparator({ label }: { readonly label: string }) {
  return (
    <div className="flex items-center gap-3 py-1">
      <div className="h-px flex-1 bg-border/65" />
      <span className="text-xs font-medium text-foreground/78">{label}</span>
      <div className="h-px flex-1 bg-border/65" />
    </div>
  );
}

interface FilterState {
  type: "" | "apply" | "cleanup";
  status: "" | IntegrationOperationRecord["status"];
  target: string;
  search: string;
}

const EMPTY_FILTERS: FilterState = { type: "", status: "", target: "", search: "" };

const TYPE_LABELS: Record<string, string> = {
  _all: "All types",
  apply: "Apply",
  cleanup: "Cleanup",
};

const STATUS_LABELS: Record<string, string> = {
  _all: "All statuses",
  success: "Success",
  partial: "Partial",
  failed: "Failed",
  blocked: "Blocked",
  noop: "No-op",
};

interface OperationsFilterBarProps {
  readonly filters: FilterState;
  readonly targetOptions: readonly string[];
  readonly hasFilters: boolean;
  readonly searchRef: React.RefObject<HTMLInputElement | null>;
  readonly onTypeChange: (v: FilterState["type"]) => void;
  readonly onStatusChange: (v: FilterState["status"]) => void;
  readonly onTargetChange: (v: string) => void;
  readonly onSearchChange: (v: string) => void;
  readonly onClear: () => void;
}

const FILTER_TRIGGER_CLASS =
  "h-7 min-h-7 gap-1.5 border-border/50 bg-transparent px-2 text-xs hover:bg-muted/30 focus:ring-0";

function OperationsFilterBar({
  filters,
  targetOptions,
  hasFilters,
  searchRef,
  onTypeChange,
  onStatusChange,
  onTargetChange,
  onSearchChange,
  onClear,
}: OperationsFilterBarProps) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border/50 px-3 py-2">
      <Select
        value={filters.type || "_all"}
        onValueChange={(v) => v && onTypeChange(v === "_all" ? "" : (v as FilterState["type"]))}
      >
        <SelectTrigger size="sm" className={FILTER_TRIGGER_CLASS} aria-label="Operation type">
          <SelectValue>
            {(v: string | null) => TYPE_LABELS[v ?? "_all"] ?? TYPE_LABELS["_all"]}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="_all">All types</SelectItem>
          <SelectItem value="apply">Apply</SelectItem>
          <SelectItem value="cleanup">Cleanup</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={filters.status || "_all"}
        onValueChange={(v) => v && onStatusChange(v === "_all" ? "" : (v as FilterState["status"]))}
      >
        <SelectTrigger size="sm" className={FILTER_TRIGGER_CLASS} aria-label="Operation status">
          <SelectValue>
            {(v: string | null) => STATUS_LABELS[v ?? "_all"] ?? STATUS_LABELS["_all"]}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="_all">All statuses</SelectItem>
          <SelectItem value="success">Success</SelectItem>
          <SelectItem value="partial">Partial</SelectItem>
          <SelectItem value="failed">Failed</SelectItem>
          <SelectItem value="blocked">Blocked</SelectItem>
          <SelectItem value="noop">No-op</SelectItem>
        </SelectContent>
      </Select>

      {targetOptions.length > 1 && (
        <Select
          value={filters.target || "_all"}
          onValueChange={(v) => v && onTargetChange(v === "_all" ? "" : v)}
        >
          <SelectTrigger size="sm" className={FILTER_TRIGGER_CLASS} aria-label="Target filter">
            <SelectValue>
              {(v: string | null) => (!v || v === "_all" ? "All targets" : v)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="_all">All targets</SelectItem>
            {targetOptions.map((e) => (
              <SelectItem key={e} value={e}>
                {e}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      <div className="relative flex min-w-[140px] flex-1 items-center">
        <input
          ref={searchRef}
          type="search"
          value={filters.search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search template or target…"
          aria-describedby="ops-search-shortcut"
          className={cn(
            "h-7 w-full rounded-[var(--miravo-radius-tight)] border border-border/50 bg-transparent pl-2 pr-7 text-xs",
            "placeholder:text-foreground/60 focus:outline-none focus:ring-1 focus:ring-ring/40",
            filters.search && "pr-2",
          )}
        />
        <span id="ops-search-shortcut" className="sr-only">
          Press slash to focus search
        </span>
        {!filters.search && (
          <kbd
            aria-hidden
            className="pointer-events-none absolute right-2 flex h-4 items-center rounded-[var(--miravo-radius-tight)] border border-border/60 bg-muted/50 px-1 font-mono text-[10px] text-foreground/65"
          >
            /
          </kbd>
        )}
      </div>

      {hasFilters && (
        <button
          type="button"
          onClick={onClear}
          className="flex h-7 items-center gap-1 rounded-[var(--miravo-radius-tight)] px-2 text-xs text-foreground/72 transition-colors hover:bg-muted/40 hover:text-foreground"
        >
          <XIcon className="size-3" />
          Clear
        </button>
      )}
    </div>
  );
}

function IntegrationsOperationsTrail({
  operations,
  totalKnown,
  isLoading,
  error,
  onRefresh,
  hasNextPage = false,
  isFetchingNextPage = false,
  loadMoreError = null,
  onRetryLoadMore,
  onLoadMore,
}: IntegrationsOperationsTrailProps) {
  const [spinning, setSpinning] = useState(false);
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleRefresh = () => {
    setSpinning(true);
    onRefresh();
    toast.success("Operations refreshed");
    setTimeout(() => setSpinning(false), 600);
  };

  const targetOptions = useMemo(() => {
    const seen = new Set<string>();
    for (const op of operations) {
      const targetLabel = op.targetLabel;
      seen.add(targetLabel);
    }
    return [...seen].sort();
  }, [operations]);

  const filtered = useMemo(() => {
    let result = operations;
    if (filters.type) result = result.filter((op) => op.operationType === filters.type);
    if (filters.status) result = result.filter((op) => op.status === filters.status);
    if (filters.target) {
      result = result.filter((op) => {
        const targetLabel = op.targetLabel;
        return targetLabel === filters.target;
      });
    }
    if (filters.search) {
      const q = filters.search.toLowerCase();
      result = result.filter((op) => {
        const targetLabel = op.targetLabel;
        return (
          operationSubject(op).toLowerCase().includes(q) ||
          formatKebabCase(operationSubject(op)).toLowerCase().includes(q) ||
          op.factoryName.toLowerCase().includes(q) ||
          targetLabel.toLowerCase().includes(q)
        );
      });
    }
    return result;
  }, [operations, filters]);

  const hasFilters =
    filters.type !== "" || filters.status !== "" || filters.target !== "" || filters.search !== "";

  const groups = useMemo(() => groupByDay(filtered), [filtered]);

  return (
    <div className="flex h-full flex-col rounded-[var(--miravo-radius-stadium-sm)] border border-border/55">
      <div className="flex items-center justify-between border-b border-border/50 px-3.5 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-foreground">Operation log</span>
          {operations.length > 0 && (
            <span className="font-mono text-xs tabular-nums text-foreground/75">
              {typeof totalKnown === "number" && totalKnown > 0 && operations.length < totalKnown
                ? `${operations.length} / ${totalKnown}`
                : String(operations.length)}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={spinning}
          aria-label="Refresh operation list"
          className="relative rounded-[var(--miravo-radius-tight)] p-1 text-foreground/70 transition-colors before:absolute before:inset-[-10px] before:content-[''] hover:bg-muted/50 hover:text-foreground disabled:pointer-events-none"
        >
          <RefreshCwIcon className={cn("size-3.5", spinning && "animate-spin")} aria-hidden />
        </button>
      </div>

      <OperationsFilterBar
        filters={filters}
        targetOptions={targetOptions}
        hasFilters={hasFilters}
        searchRef={searchRef}
        onTypeChange={(v) => setFilters((f) => ({ ...f, type: v }))}
        onStatusChange={(v) => setFilters((f) => ({ ...f, status: v }))}
        onTargetChange={(v) => setFilters((f) => ({ ...f, target: v }))}
        onSearchChange={(v) => setFilters((f) => ({ ...f, search: v }))}
        onClear={() => setFilters(EMPTY_FILTERS)}
      />

      <div className="flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto overscroll-y-contain p-3">
        {error && <p className="py-2 text-xs text-destructive">✕ {error.message}</p>}

        {isLoading && operations.length === 0 && !error && (
          <p className="py-4 text-sm text-foreground/75">Loading…</p>
        )}

        {!isLoading && operations.length === 0 && !error && (
          <IntegrationsOperationLogEmptyPlaceholder />
        )}

        {!isLoading && operations.length > 0 && filtered.length === 0 && (
          <p className="py-6 text-center text-sm text-foreground/75">
            No operations match your filters.{" "}
            <button
              type="button"
              onClick={() => setFilters(EMPTY_FILTERS)}
              className="text-primary hover:underline"
            >
              Clear filters
            </button>
          </p>
        )}

        {hasFilters && filtered.length > 0 && filtered.length !== operations.length && (
          <p className="text-xs text-foreground/75">
            Showing{" "}
            <span className="font-medium tabular-nums text-foreground">{filtered.length}</span> of{" "}
            <span className="tabular-nums">{operations.length}</span> loaded
          </p>
        )}

        {!hasFilters &&
          typeof totalKnown === "number" &&
          totalKnown > 0 &&
          operations.length < totalKnown && (
            <p className="text-xs text-foreground/75">
              Showing{" "}
              <span className="font-medium tabular-nums text-foreground">{operations.length}</span>{" "}
              of <span className="tabular-nums">{totalKnown}</span>. Load more for older entries.
            </p>
          )}

        <AnimatePresence initial={false}>
          {groups.map((group) => (
            <motion.div key={group.label} className="flex flex-col gap-2">
              <DateSeparator label={group.label} />
              <AnimatePresence initial={false}>
                {group.ops.map((op) => (
                  <motion.div
                    key={`${op.operationId}-${op.completedAt}`}
                    initial={filtered.length > 40 ? false : { opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ type: "spring", stiffness: 400, damping: 35 }}
                  >
                    <LogRow operation={op} />
                  </motion.div>
                ))}
              </AnimatePresence>
            </motion.div>
          ))}
        </AnimatePresence>

        {loadMoreError ? (
          <div
            role="alert"
            className="flex shrink-0 flex-col items-center gap-2 border-t border-border/50 pt-3 pb-1 text-center"
          >
            <p className="text-xs text-destructive">
              Could not load older entries: {loadMoreError.message}
            </p>
            {onRetryLoadMore ? (
              <Button type="button" variant="outline" size="sm" onClick={onRetryLoadMore}>
                Retry
              </Button>
            ) : null}
          </div>
        ) : hasNextPage && onLoadMore ? (
          <div className="flex shrink-0 justify-center border-t border-border/50 pt-3 pb-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-w-[7rem]"
              disabled={isFetchingNextPage}
              aria-busy={isFetchingNextPage}
              aria-label={isFetchingNextPage ? "Loading older operations" : "Load older operations"}
              onClick={onLoadMore}
            >
              {isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export { IntegrationsOperationsTrail };
