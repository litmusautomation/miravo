import {
  AlertCircleIcon,
  BanIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronsUpDownIcon,
  CircleDotIcon,
  ClockIcon,
  InfoIcon,
  Loader2Icon,
  XCircleIcon,
} from "lucide-react";
import { AnimatePresence, motion, PresenceContext } from "motion/react";
import type { ComponentType } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { AnimatedListItem } from "@/components/ui/animated-list";
import { Badge } from "@/components/ui/badge";
import type {
  OperationLogEntry,
  OperationState,
  PhaseState,
  ResourceEntry,
} from "@/hooks/use-integration-stream";
import { cn } from "@/lib/utils";

export function OperationResolutionHint({
  type: _type,
  errorMessage: _errorMessage,
  className: _className,
}: {
  readonly type: "apply" | "cleanup";
  readonly errorMessage?: string;
  readonly className?: string;
}) {
  return null;
}

const COPY_BTN_ON_ERROR_SURFACE = "text-destructive hover:bg-destructive/25 hover:text-foreground";

const PHASE_LABELS: Record<string, string> = {
  device: "Devices",
  tags: "Tags",
  model: "Models",
  asset: "Assets",
  "param-sync": "Parameters",
};

function phaseLabel(phase: string): string {
  return PHASE_LABELS[phase] ?? phase;
}

function actionBadgeClass(action: string): string {
  switch (action) {
    case "create":
      return "border border-success/30 bg-success/15 text-success";
    case "update":
      return "border border-chart-3/30 bg-chart-3/15 text-chart-3";
    case "replace":
      return "border border-warning/30 bg-warning/15 text-warning";
    case "delete":
      return "border border-destructive/30 bg-destructive/15 text-destructive";
    case "noop":
      return "border border-border/60 bg-muted/70 text-foreground/75";
    default:
      return "border border-border/50 bg-muted/80 text-foreground/85";
  }
}

function actionLabel(action: string): string {
  return action === "noop" ? "no-op" : action;
}

function ResourceStatusIcon({ status }: { readonly status: "pending" | "success" | "failed" }) {
  switch (status) {
    case "success":
      return <CheckCircle2Icon className="size-3.5 shrink-0 text-success" />;
    case "failed":
      return <XCircleIcon className="size-3.5 shrink-0 text-destructive" />;
    case "pending":
      return <Loader2Icon className="size-3.5 shrink-0 animate-spin text-primary/90" />;
  }
}

function PhaseStatusIcon({ status }: { readonly status: PhaseState["status"] }) {
  switch (status) {
    case "done":
      return <CheckCircle2Icon className="size-3.5 text-success" />;
    case "active":
      return <Loader2Icon className="size-3.5 animate-spin text-primary" />;
    case "pending":
      return <CircleDotIcon className="size-3.5 text-foreground/55" />;
  }
}

function ResourceRow({ entry }: { readonly entry: ResourceEntry }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="flex min-w-0 flex-col">
      <button
        type="button"
        className={cn(
          "flex items-center gap-2 rounded-[var(--miravo-radius-tight)] px-2 py-1 text-left transition-colors",
          entry.error ? "cursor-pointer hover:bg-muted/40" : "cursor-default",
        )}
        onClick={() => entry.error && setExpanded(!expanded)}
        disabled={!entry.error}
      >
        <ResourceStatusIcon status={entry.status} />
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
          {entry.name}
        </span>
        <span
          className={cn(
            "inline-flex rounded-[var(--miravo-radius-tight)] px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider",
            actionBadgeClass(entry.action),
          )}
        >
          {actionLabel(entry.action)}
        </span>
        {entry.error && (
          <ChevronDownIcon
            className={cn(
              "size-3 text-foreground/75 transition-transform",
              expanded && "rotate-180",
            )}
          />
        )}
      </button>
      <AnimatePresence initial={false}>
        {expanded && entry.error && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="mb-0 flex min-w-0 w-full items-center gap-1.5 rounded-[var(--miravo-radius-tight)] border border-destructive/40 bg-destructive/15 px-2.5 py-1.5 text-[10px] font-medium leading-relaxed">
              <p className="min-w-0 flex-1 text-left whitespace-normal break-words text-destructive [overflow-wrap:anywhere]">
                {entry.error}
              </p>
              <CopyButton
                value={entry.error}
                label="Copy error"
                className={cn(COPY_BTN_ON_ERROR_SURFACE, "shrink-0")}
              />
            </div>
            <OperationResolutionHint
              type="apply"
              errorMessage={entry.error}
              className="mb-1 mt-2.5 w-full min-w-0"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function PhaseSection({
  phase,
  open,
  onOpenChange,
}: {
  readonly phase: PhaseState;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const completed = phase.resources.length;
  const isFull = completed === phase.total;
  const hasResources = phase.resources.length > 0;

  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        className={cn(
          "flex w-full items-center gap-2 rounded-[var(--miravo-radius-tight)] px-1 py-1 text-left transition-colors",
          hasResources && "hover:bg-muted/40",
          !hasResources && "cursor-default",
        )}
        disabled={!hasResources}
        aria-expanded={hasResources ? open : undefined}
        onClick={() => hasResources && onOpenChange(!open)}
      >
        <PhaseStatusIcon status={phase.status} />
        <span className="text-xs font-medium tracking-wide text-foreground">
          {phaseLabel(phase.name)}
        </span>
        <span className="font-mono text-[10px] text-foreground/70">
          {completed}/{phase.total}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {isFull && phase.status === "done" && (
            <CheckCircle2Icon className="size-3 text-success" />
          )}
          {hasResources && (
            <ChevronDownIcon
              className={cn(
                "size-3 text-foreground/75 transition-transform",
                !open && "-rotate-90",
              )}
              aria-hidden
            />
          )}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {hasResources && open && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="ml-2 flex min-w-0 flex-col border-l border-border/55 pl-2.5 pr-1.5 pb-1 pt-0.5">
              <PresenceContext.Provider value={null}>
                {phase.resources.map((entry, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: resources are append-only
                  <AnimatedListItem key={`${entry.name}-${i}`} variant="subtle">
                    <ResourceRow entry={entry} />
                  </AnimatedListItem>
                ))}
              </PresenceContext.Provider>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function OperationProgressBar({ operation }: { readonly operation: OperationState }) {
  const isComplete = operation.status === "complete";
  const isCancelled = operation.status === "cancelled";
  const hasFailed = operation.failed > 0;
  const pct =
    operation.totalPlanned > 0
      ? Math.min(100, (planProgressProcessed(operation) / operation.totalPlanned) * 100)
      : 0;
  const percent = Math.round(pct);

  return (
    <div
      className="h-1 w-full overflow-hidden rounded-full bg-muted/55"
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Operation progress"
    >
      <motion.div
        aria-hidden="true"
        className={cn(
          "h-full rounded-full transition-colors duration-500",
          isCancelled ? "bg-foreground/30" : isComplete && !hasFailed ? "bg-success" : "bg-warning",
        )}
        initial={{ width: "0%" }}
        animate={{ width: `${pct}%` }}
        transition={{ duration: 0.4, ease: [0.25, 0.1, 0.25, 1] }}
      />
    </div>
  );
}

/** Server SSE `complete.duration` is milliseconds (`performance.now()` delta). */
function elapsedSecondsForDisplay(operation: OperationState): number {
  if (operation.duration != null) {
    return operation.duration / 1000;
  }
  return (Date.now() - operation.startedAt) / 1000;
}

function planProgressProcessed(operation: OperationState): number {
  const raw = operation.applied + operation.failed;
  return operation.totalPlanned > 0 ? Math.min(raw, operation.totalPlanned) : raw;
}

type ProgressHeaderStatus = "complete" | "partial" | "cancelled" | "error" | "running";

interface ProgressHeaderStatusIcon {
  readonly Icon: ComponentType<{ className?: string }>;
  readonly className: string;
}

const PROGRESS_HEADER_STATUS_ICONS: Record<ProgressHeaderStatus, ProgressHeaderStatusIcon> = {
  complete: { Icon: CheckCircle2Icon, className: "size-4 text-success" },
  partial: { Icon: AlertCircleIcon, className: "size-4 text-warning" },
  cancelled: { Icon: BanIcon, className: "size-4 text-foreground/65" },
  error: { Icon: XCircleIcon, className: "size-4 text-destructive" },
  running: { Icon: Loader2Icon, className: "size-4 animate-spin text-warning" },
};

function StatusIcon({
  icon: Icon,
  className,
}: {
  readonly icon: ComponentType<{ className?: string }>;
  readonly className: string;
}) {
  return (
    <motion.div
      initial={{ scale: 0, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={{ type: "spring", stiffness: 500, damping: 30 }}
      className="shrink-0"
    >
      <Icon className={className} />
    </motion.div>
  );
}

function ProgressHeader({
  operation,
  sourceLabel,
  isAllExpanded,
  onToggleAll,
}: {
  readonly operation: OperationState;
  readonly sourceLabel: string;
  readonly isAllExpanded?: boolean;
  readonly onToggleAll?: () => void;
}) {
  const elapsed = elapsedSecondsForDisplay(operation);
  const total = planProgressProcessed(operation);
  const isComplete = operation.status === "complete";
  const isCancelled = operation.status === "cancelled";
  const isError = operation.status === "error";
  const hasFailed = operation.failed > 0;
  const headerStatus: ProgressHeaderStatus =
    isComplete && !hasFailed
      ? "complete"
      : isComplete && hasFailed
        ? "partial"
        : isCancelled
          ? "cancelled"
          : isError
            ? "error"
            : "running";
  const statusIcon = PROGRESS_HEADER_STATUS_ICONS[headerStatus];

  return (
    <div
      className={cn(
        "sticky top-0 z-10 flex min-w-0 w-full flex-col gap-1.5 rounded-[var(--miravo-radius-stadium-sm)] border px-3 pt-2.5 pb-3.5 backdrop-blur-sm transition-colors duration-500",
        isComplete && !hasFailed && "border-success/30 bg-success/5",
        isComplete && hasFailed && "border-warning/30 bg-warning/5",
        isCancelled && "border-border/60 bg-muted/50",
        isError && "border-destructive/30 bg-destructive/5",
        !isComplete && !isCancelled && !isError && "border-warning/20 bg-warning/5",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <AnimatePresence mode="wait" initial={false}>
          <StatusIcon key={headerStatus} icon={statusIcon.Icon} className={statusIcon.className} />
        </AnimatePresence>

        <span className="text-xs font-medium leading-none text-foreground">
          {isCancelled
            ? "Cancelled"
            : isComplete
              ? hasFailed
                ? "Completed with errors"
                : "Complete"
              : isError
                ? "Failed"
                : operation.retryPending
                  ? `Failed, retrying attempt ${operation.attempt ? operation.attempt + 1 : 2}/${operation.maxAttempts} in ${operation.retryDelayMs ? operation.retryDelayMs / 1000 : 3}s...`
                  : operation.attempt && operation.maxAttempts && operation.attempt > 1
                    ? `Retrying attempt ${operation.attempt}/${operation.maxAttempts}...`
                    : operation.type === "apply"
                      ? "Applying..."
                      : "Cleaning up..."}
        </span>

        <span className="w-full min-w-0 text-[10px] leading-tight text-foreground/78">
          <span className="font-sans break-words">{sourceLabel}</span>
          <span className="font-mono break-words">{` → ${operation.targetLabel}`}</span>
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge
              variant="secondary"
              className="h-5 min-h-5 gap-0 overflow-hidden border border-border/50 bg-muted/70 px-1.5 !py-0 font-mono text-[10px] leading-none text-foreground shadow-sm [&>span]:inline-flex [&>span]:items-center"
            >
              <span className="gap-1">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={total}
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ type: "spring", stiffness: 500, damping: 35 }}
                    className="inline tabular-nums"
                  >
                    {total}
                  </motion.span>
                </AnimatePresence>
                /{operation.totalPlanned}
                <span className="text-foreground/72">
                  {operation.type === "apply" ? "applied" : "deleted"}
                </span>
              </span>
            </Badge>
            <AnimatePresence initial={false}>
              {operation.failed > 0 && (
                <motion.div
                  className="inline-flex items-center"
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={{ type: "spring", stiffness: 500, damping: 30 }}
                >
                  <Badge
                    variant="destructive"
                    className="h-5 min-h-5 gap-0 border border-destructive/35 bg-destructive/20 px-1.5 !py-0 font-mono text-[10px] font-semibold leading-none text-destructive"
                  >
                    {operation.failed} failed
                  </Badge>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="inline-flex items-center gap-1 font-mono text-[10px] leading-none text-foreground/75">
              <ClockIcon className="size-3 shrink-0 block text-foreground/65" aria-hidden />
              <span className="tabular-nums leading-none">
                {typeof elapsed === "number" ? `${elapsed.toFixed(1)}s` : "..."}
              </span>
            </span>
            {onToggleAll && (
              <div className="flex items-center border-l border-border/40 pl-2">
                <button
                  type="button"
                  onClick={onToggleAll}
                  className="flex size-4.5 items-center justify-center rounded-[var(--miravo-radius-tight)] text-foreground/55 transition-colors hover:bg-muted/60 hover:text-foreground"
                  aria-label={isAllExpanded ? "Collapse all phases" : "Expand all phases"}
                  title={isAllExpanded ? "Collapse all" : "Expand all"}
                >
                  <ChevronsUpDownIcon
                    className={cn(
                      "size-3.5 transition-transform duration-300",
                      !isAllExpanded && "opacity-70 scale-y-[-1]",
                    )}
                  />
                </button>
              </div>
            )}
          </div>
        </div>

        <OperationProgressBar operation={operation} />
      </div>
    </div>
  );
}

function streamScrollContainer(containerEl: HTMLElement | null): HTMLElement | null {
  if (!containerEl) return null;
  return containerEl.closest("[data-edge-op-scroll]") ?? containerEl.closest(".overflow-y-auto");
}

const TAIL_FOLLOW_GAP_PX = 350;

function scrollStreamTailIntoView(tailEl: HTMLElement | null): void {
  tailEl?.scrollIntoView({ block: "end", behavior: "auto", inline: "nearest" });
}

function scheduleReliableTailScroll(tailEl: HTMLElement | null): void {
  const run = (): void => scrollStreamTailIntoView(tailEl);
  run();
  requestAnimationFrame(run);
  requestAnimationFrame(() => requestAnimationFrame(run));
  window.setTimeout(run, 0);
  window.setTimeout(run, 48);
  window.setTimeout(run, 120);
}

interface DeployProgressProps {
  readonly operation: OperationState;
  readonly logs?: readonly OperationLogEntry[];
}

function StreamLogList({ logs }: { readonly logs: readonly OperationLogEntry[] }) {
  if (logs.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 px-2 pb-2">
      {logs.map((log) => (
        <div
          key={log.id}
          className={cn(
            "flex min-w-0 items-start gap-2 rounded-[var(--miravo-radius-tight)] border px-2.5 py-2 text-xs",
            log.level === "error"
              ? "border-destructive/35 bg-destructive/12 text-destructive"
              : log.level === "warn"
                ? "border-warning/35 bg-warning/12 text-warning"
                : "border-primary/25 bg-primary/8 text-foreground/82",
          )}
        >
          {log.level === "info" ? (
            <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
          ) : (
            <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          )}
          <span className="min-w-0 wrap-anywhere">{log.message}</span>
        </div>
      ))}
    </div>
  );
}

function DeployProgress({ operation, logs }: DeployProgressProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const followingTailRef = useRef(true);
  const operationStatusRef = useRef(operation.status);
  operationStatusRef.current = operation.status;
  const wasRunningBeforeTerminalRef = useRef(false);
  const [collapsedPhases, setCollapsedPhases] = useState<Set<string>>(new Set());

  const sourceLabel = operation.label;

  useLayoutEffect(() => {
    const scrollRoot = streamScrollContainer(containerRef.current);
    if (!scrollRoot) return;

    const onScroll = (): void => {
      const gap = scrollRoot.scrollHeight - scrollRoot.scrollTop - scrollRoot.clientHeight;
      followingTailRef.current = gap < TAIL_FOLLOW_GAP_PX;
    };

    scrollRoot.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    return () => {
      scrollRoot.removeEventListener("scroll", onScroll);
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when streamed rows/counters change
  useLayoutEffect(() => {
    if (operation.status === "running") {
      if (followingTailRef.current) {
        scrollStreamTailIntoView(tailRef.current);
      }
      wasRunningBeforeTerminalRef.current = true;
      return;
    }

    if (wasRunningBeforeTerminalRef.current) {
      scheduleReliableTailScroll(tailRef.current);
      wasRunningBeforeTerminalRef.current = false;
    }
  }, [operation.status, operation.applied, operation.failed, operation.phases]);

  useEffect(() => {
    if (operation.status !== "running") return;

    const node = containerRef.current;
    if (!node) return;

    let frameId = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        if (operationStatusRef.current !== "running") return;
        if (!followingTailRef.current) return;
        scrollStreamTailIntoView(tailRef.current);
      });
    });

    observer.observe(node);
    if (followingTailRef.current) {
      scrollStreamTailIntoView(tailRef.current);
    }

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frameId);
    };
  }, [operation.status]);

  const hasAnyPhases = operation.phases.length > 0;
  const isAllExpanded = collapsedPhases.size === 0;

  const toggleAll = () => {
    if (isAllExpanded) {
      setCollapsedPhases(new Set(operation.phases.map((p) => p.name)));
    } else {
      setCollapsedPhases(new Set());
    }
  };

  return (
    <div ref={containerRef} className="flex min-w-0 w-full flex-col gap-2">
      <ProgressHeader
        operation={operation}
        sourceLabel={sourceLabel}
        isAllExpanded={isAllExpanded}
        onToggleAll={hasAnyPhases ? toggleAll : undefined}
      />
      <div className="flex flex-col gap-1 px-2 pt-2 pb-4">
        {operation.phases.map((phase) => (
          <div key={phase.name}>
            <PhaseSection
              phase={phase}
              open={!collapsedPhases.has(phase.name)}
              onOpenChange={(open) => {
                setCollapsedPhases((prev) => {
                  const next = new Set(prev);
                  if (open) next.delete(phase.name);
                  else next.add(phase.name);
                  return next;
                });
              }}
            />
          </div>
        ))}
      </div>

      <AnimatePresence initial={false}>
        {operation.error && operation.retryPending && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className="sticky bottom-2 z-20 mx-2 mt-auto mb-2 flex items-center gap-2 overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] border border-destructive/40 bg-destructive/15 px-3 py-2 text-xs font-medium text-destructive shadow-md backdrop-blur-md"
          >
            <Loader2Icon className="size-4 shrink-0 animate-spin" />
            <span className="truncate">{operation.error}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {operation.error && operation.status === "error" && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginTop: 0 }}
            animate={{ opacity: 1, height: "auto", marginTop: 8 }}
            exit={{ opacity: 0, height: 0, marginTop: 0 }}
            transition={{ duration: 0.2 }}
            className="mx-2 mb-4 flex min-w-0 flex-col gap-0 overflow-hidden rounded-[var(--miravo-radius-stadium-sm)] border border-destructive/40 bg-destructive/15 px-3 py-2 text-xs font-medium"
          >
            <div className="flex min-w-0 items-center gap-2">
              <p className="min-w-0 flex-1 text-left wrap-anywhere text-destructive">
                {operation.error}
              </p>
              <CopyButton
                value={operation.error}
                label="Copy error"
                className={cn(COPY_BTN_ON_ERROR_SURFACE, "shrink-0")}
              />
            </div>
            <OperationResolutionHint
              type={operation.type}
              errorMessage={operation.error}
              className="mt-3 w-full min-w-0"
            />
          </motion.div>
        )}
      </AnimatePresence>

      {logs && logs.length > 0 ? <StreamLogList logs={logs} /> : null}

      <div ref={tailRef} className="h-px w-full shrink-0" aria-hidden />
    </div>
  );
}

export { DeployProgress };
