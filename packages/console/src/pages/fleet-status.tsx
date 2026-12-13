import type { ReactNode } from "react";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatIntegerCount, formatLargeIntegerCount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

type StatusFilter = "" | "healthy" | "faulted" | "quarantined";
type Tone = "success" | "warning" | "destructive" | "foreground" | "primary";

const PIP_CLASS: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  foreground: "bg-foreground/60",
  primary: "bg-primary",
};

const VALUE_TONE_CLASS: Record<Tone, string> = {
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
  foreground: "text-foreground",
  primary: "text-primary",
};

const ADAPTER_LABEL: Record<string, string> = {
  mqtt: "MQTT",
  sparkplug: "Sparkplug B",
  s7: "Siemens S7",
  opcua: "OPC UA",
  modbus: "Modbus",
};

function CellEyebrow({ label, pip, pulse }: { label: string; pip?: Tone; pulse?: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      {pip &&
        (pulse ? (
          <span aria-hidden className="relative flex size-1.5 shrink-0 items-center justify-center">
            <span
              className={cn(
                "absolute inline-flex h-full w-full animate-ping rounded-full opacity-75",
                PIP_CLASS[pip],
              )}
            />
            <span className={cn("relative inline-flex size-1.5 rounded-full", PIP_CLASS[pip])} />
          </span>
        ) : (
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", PIP_CLASS[pip])} />
        ))}
      <span className="truncate text-[10px] font-medium uppercase tracking-(--miravo-tracking-eyebrow) text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

function CellValue({
  children,
  tone = "foreground",
  live,
}: {
  children: ReactNode;
  tone?: Tone;
  live?: boolean;
}) {
  return (
    <span
      {...(live ? { role: "status", "aria-live": "polite" as const } : {})}
      className={cn(
        "mt-1 block min-w-0 truncate font-mono text-2xl font-semibold tabular-nums leading-none transition-colors duration-300",
        VALUE_TONE_CLASS[tone],
      )}
    >
      {children}
    </span>
  );
}

function CellCaption({ children }: { children: ReactNode }) {
  return (
    <span className="mt-1 min-w-0 truncate text-[10px] text-muted-foreground">{children}</span>
  );
}

interface FleetStatusProps {
  readonly statusFilter: StatusFilter;
  readonly onStatusFilter: (status: StatusFilter) => void;
}

function nextHealthStatusFilter(
  currentStatusFilter: StatusFilter,
  targetStatusFilter: Exclude<StatusFilter, "" | "quarantined">,
): StatusFilter {
  return currentStatusFilter === targetStatusFilter ? "" : targetStatusFilter;
}

function FleetStatus({ statusFilter, onStatusFilter }: FleetStatusProps) {
  const { assets, tps, memberValueCount, availableAdapters, adapterMetrics } = useEngineStore(
    useShallow((s) => ({
      assets: s.assets,
      tps: s.tps,
      memberValueCount: s.memberValueCount,
      availableAdapters: s.availableAdapters,
      adapterMetrics: s.adapterMetrics,
    })),
  );

  const stats = useMemo(() => {
    const healthy = assets.filter((i) => !i.isQuarantined && i.activeFaults.length === 0).length;
    const faulted = assets.filter((i) => !i.isQuarantined && i.activeFaults.length > 0).length;
    const quarantined = assets.filter((i) => i.isQuarantined).length;
    const total = assets.length;
    const pct = total > 0 ? Math.round((healthy / total) * 100) : 100;
    const activeFaultCount = assets.reduce((sum, i) => sum + i.activeFaults.length, 0);
    const modelCount = new Set(assets.map((i) => i.model)).size;
    const affectedCount = new Set(assets.filter((i) => i.activeFaults.length > 0).map((i) => i.id))
      .size;
    return {
      healthy,
      faulted,
      quarantined,
      total,
      pct,
      activeFaultCount,
      modelCount,
      affectedCount,
    };
  }, [assets]);

  const adapters = useMemo(() => {
    const enabled = availableAdapters.filter((a) => a.enabled);
    const totalMessages = enabled.reduce((sum, a) => {
      const m = adapterMetrics.find((x) => x.name === a.name)?.metrics;
      return sum + (m?.messagesPublished ?? 0);
    }, 0);
    const totalErrors = enabled.reduce((sum, a) => {
      const m = adapterMetrics.find((x) => x.name === a.name)?.metrics;
      return sum + (m?.errorsCount ?? 0);
    }, 0);
    const labels = enabled.map((a) => ADAPTER_LABEL[a.name] ?? a.name);
    return { enabled, totalMessages, totalErrors, labels };
  }, [availableAdapters, adapterMetrics]);

  const hasFaults = stats.activeFaultCount > 0;
  const healthPip: Tone = hasFaults ? "destructive" : stats.quarantined > 0 ? "warning" : "success";
  const healthFilterTarget: StatusFilter = hasFaults ? "faulted" : "healthy";

  return (
    <section
      aria-label="Asset status"
      className="grid w-full min-w-0 max-w-full grid-cols-2 overflow-hidden rounded-(--miravo-radius-stadium-sm) border *:border-border/40 *:odd:border-r *:nth-[-n+2]:border-b @2xl/main:grid-cols-4 @2xl/main:*:border-b-0 @2xl/main:*:not-last:border-r"
    >
      <button
        type="button"
        onClick={() => onStatusFilter(nextHealthStatusFilter(statusFilter, healthFilterTarget))}
        aria-pressed={statusFilter === "healthy" || statusFilter === "faulted"}
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-hidden px-4 py-3 text-left outline-none transition-colors duration-150",
          "hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          (statusFilter === "healthy" || statusFilter === "faulted") && "bg-muted/50",
        )}
      >
        <CellEyebrow label="Health" pip={healthPip} />
        <CellValue tone={hasFaults ? "destructive" : "success"}>{stats.pct}%</CellValue>
        <CellCaption>
          {stats.total === 0
            ? "No assets"
            : [
                `${stats.total} asset${stats.total === 1 ? "" : "s"}`,
                stats.faulted > 0 && `${stats.faulted} faulted`,
                stats.quarantined > 0 && `${stats.quarantined} quarantined`,
                `${stats.modelCount} model${stats.modelCount === 1 ? "" : "s"}`,
              ]
                .filter(Boolean)
                .join(" · ")}
        </CellCaption>
        <span className="sr-only">Filter to {healthFilterTarget} assets</span>
      </button>

      <button
        type="button"
        onClick={() => onStatusFilter(statusFilter === "faulted" ? "" : "faulted")}
        aria-pressed={statusFilter === "faulted"}
        className={cn(
          "flex min-w-0 flex-1 flex-col overflow-hidden px-4 py-3 text-left outline-none transition-colors duration-150",
          "hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          statusFilter === "faulted" && "bg-muted/50",
        )}
      >
        <CellEyebrow label="Faults" pip={hasFaults ? "destructive" : "success"} />
        <CellValue tone={hasFaults ? "destructive" : "foreground"} live>
          {stats.activeFaultCount}
        </CellValue>
        <CellCaption>
          {hasFaults
            ? `${stats.affectedCount} asset${stats.affectedCount === 1 ? "" : "s"} affected`
            : "all clear"}
        </CellCaption>
        <span className="sr-only">Filter to faulted assets</span>
      </button>

      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              to="/tags"
              className="flex min-w-0 flex-1 flex-col overflow-hidden px-4 py-3 outline-none transition-colors duration-150 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            />
          }
        >
          <CellEyebrow label="Tags" pip="primary" pulse />
          <CellValue>{formatLargeIntegerCount(memberValueCount)}</CellValue>
          <CellCaption>
            <span className="font-mono tabular-nums">{tps.toFixed(1)}</span> tps · live
          </CellCaption>
          <span className="sr-only">Open tag stream</span>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <div className="flex flex-col gap-0.5 text-[11px]">
            <span>Live tags tracked across the fleet.</span>
            {memberValueCount >= 1_000_000 && (
              <span className="font-mono tabular-nums text-muted-foreground">
                {formatIntegerCount(memberValueCount)} tags
              </span>
            )}
            <span className="text-muted-foreground">
              Updating at <span className="font-mono tabular-nums">{tps.toFixed(1)}</span> per
              second.
            </span>
          </div>
        </TooltipContent>
      </Tooltip>

      {adapters.enabled.length > 0 && (
        <ProtocolCell
          labels={adapters.labels}
          totalMessages={adapters.totalMessages}
          totalErrors={adapters.totalErrors}
          perAdapter={adapters.enabled.map((a) => ({
            name: ADAPTER_LABEL[a.name] ?? a.name,
            metrics: adapterMetrics.find((x) => x.name === a.name)?.metrics,
          }))}
        />
      )}
    </section>
  );
}

function ProtocolCell({
  labels,
  totalMessages,
  totalErrors,
  perAdapter,
}: {
  readonly labels: ReadonlyArray<string>;
  readonly totalMessages: number;
  readonly totalErrors: number;
  readonly perAdapter: ReadonlyArray<{
    readonly name: string;
    readonly metrics:
      | {
          readonly messagesPublished: number;
          readonly errorsCount: number;
        }
      | undefined;
  }>;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/control"
            className="flex min-w-0 flex-1 flex-col overflow-hidden px-4 py-3 outline-none transition-colors duration-150 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <CellEyebrow label="Protocol" pip="primary" pulse />
        <CellValue tone={totalErrors > 0 ? "warning" : "foreground"} live>
          {formatLargeIntegerCount(totalMessages)}
        </CellValue>
        <CellCaption>
          {labels.join(" · ")}
          {totalErrors > 0 && ` · ${totalErrors} error${totalErrors === 1 ? "" : "s"}`}
        </CellCaption>
        <span className="sr-only">Open control — protocol adapters</span>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <div className="flex flex-col gap-1 text-[11px]">
          <span>Messages published since session start.</span>
          {totalMessages >= 1_000_000 && (
            <span className="font-mono tabular-nums text-muted-foreground">
              {formatIntegerCount(totalMessages)} total
            </span>
          )}
          <div className="flex flex-col gap-0.5 border-t border-tooltip-border/60 pt-1">
            {perAdapter.map((a) => (
              <div key={a.name} className="flex items-center gap-2">
                <span className="font-medium">{a.name}</span>
                <span className="font-mono tabular-nums">
                  {formatIntegerCount(a.metrics?.messagesPublished ?? 0)} msg
                </span>
                {a.metrics && a.metrics.errorsCount > 0 && (
                  <span className="font-mono tabular-nums text-destructive">
                    · {a.metrics.errorsCount} err
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

export { FleetStatus, nextHealthStatusFilter };
