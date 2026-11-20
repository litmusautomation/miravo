import type { AdapterMetrics, AvailableAdapter } from "@miravo/shared";
import {
  Activity,
  AlertTriangle,
  ArrowRightIcon,
  CheckCircle2,
  ChevronDown,
  Circle,
  Cpu,
  Loader2,
  PowerOff,
  Radio,
  Server,
  XCircle,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { ProtocolSettings } from "@/components/protocol-settings";
import { TransitionNavLink } from "@/components/transition-nav-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { formatIntegerCount } from "@/lib/format";
import { cn } from "@/lib/utils";

interface ProtocolCardProps {
  readonly adapter: AvailableAdapter;
  readonly metrics: AdapterMetrics | undefined;
}

const ADAPTER_ICONS: Record<string, typeof Radio> = {
  mqtt: Radio,
  sparkplug: Radio,
  opcua: Server,
  modbus: Cpu,
  s7: Cpu,
};

const ADAPTER_LABELS: Record<string, string> = {
  mqtt: "MQTT",
  sparkplug: "Sparkplug B",
  s7: "Siemens S7",
  opcua: "OPC UA",
  modbus: "Modbus TCP",
};

function StatusBadge({ adapter }: { readonly adapter: AvailableAdapter }) {
  const key = adapter.pending ? "pending" : adapter.enabled ? "enabled" : "disabled";
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={key}
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.8 }}
        transition={{ type: "spring", stiffness: 500, damping: 30 }}
      >
        {adapter.pending ? (
          <Badge className="gap-1 bg-info/20 text-info hover:bg-info/20">
            <Loader2 className="size-3 animate-spin" />
            Updating...
          </Badge>
        ) : !adapter.enabled ? (
          <Badge variant="outline" className="gap-1 text-muted-foreground">
            <Circle className="size-2" />
            Disabled
          </Badge>
        ) : (
          <Badge className="gap-1 bg-success/20 text-success hover:bg-success/20">
            <CheckCircle2 className="size-3" />
            Enabled
          </Badge>
        )}
      </motion.div>
    </AnimatePresence>
  );
}

function ConnectionBadge({ metrics }: { readonly metrics: AdapterMetrics | undefined }) {
  if (!metrics) return null;
  if (metrics.brokerConnected === true) {
    return (
      <Badge variant="outline" className="gap-1 text-success">
        <CheckCircle2 className="size-3" />
        Broker connected
      </Badge>
    );
  }
  if (!metrics.connected) {
    return (
      <Badge variant="destructive" className="gap-1">
        <XCircle className="size-3" />
        Disconnected
      </Badge>
    );
  }
  return null;
}

function HealthBadge({ health }: { readonly health: AdapterMetrics["health"] }) {
  if (!health) return null;
  const colors: Record<string, string> = {
    healthy: "bg-success/20 text-success hover:bg-success/20",
    busy: "bg-warning/20 text-warning hover:bg-warning/20",
    saturated: "bg-destructive/20 text-destructive hover:bg-destructive/20",
  };
  const state = health.state;
  const iconClass = "size-3 shrink-0";
  const icon =
    state === "healthy" ? (
      <CheckCircle2 className={iconClass} aria-hidden />
    ) : state === "busy" ? (
      <Activity className={iconClass} aria-hidden />
    ) : state === "saturated" ? (
      <AlertTriangle className={iconClass} aria-hidden />
    ) : null;
  return (
    <Badge className={cn("gap-1", colors[state] ?? "")}>
      {icon}
      {state}
    </Badge>
  );
}

function ProtocolStatTile({
  label,
  value,
  valueClassName,
}: {
  readonly label: string;
  readonly value: string;
  readonly valueClassName?: string;
}) {
  return (
    <div className="flex min-h-[3.35rem] flex-col justify-center rounded-[var(--miravo-radius-stadium-sm)] border border-border/55 px-3 py-2 transition-colors hover:border-muted-foreground/25">
      <span className="blueprint-title text-[10px] leading-tight text-muted-foreground">
        {label}
      </span>
      <span
        className={cn(
          "mt-1.5 font-mono text-[13px] leading-none tabular-nums tracking-tight text-foreground",
          valueClassName,
        )}
      >
        {value}
      </span>
    </div>
  );
}

function MetricsDetail({ metrics }: { readonly metrics: AdapterMetrics }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      <ProtocolStatTile
        label="Messages sent"
        value={formatIntegerCount(metrics.messagesPublished)}
      />
      <ProtocolStatTile label="Attempted" value={formatIntegerCount(metrics.messagesAttempted)} />
      <ProtocolStatTile
        label="Skipped (unchanged)"
        value={formatIntegerCount(metrics.messagesFiltered)}
      />
      <ProtocolStatTile
        label="Errors"
        value={formatIntegerCount(metrics.errorsCount)}
        valueClassName={metrics.errorsCount > 0 ? "text-destructive" : undefined}
      />
      <ProtocolStatTile label="Publish latency" value={`${metrics.lastPublishMs.toFixed(1)} ms`} />
      {metrics.health ? (
        <ProtocolStatTile label="Queued messages" value={String(metrics.health.pendingWorkCount)} />
      ) : null}
    </div>
  );
}

function ProtocolCard({ adapter, metrics }: ProtocolCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const commandMutation = useEngineCommandMutation();

  const Icon = ADAPTER_ICONS[adapter.name] ?? Server;
  const label = ADAPTER_LABELS[adapter.name] ?? adapter.name;

  const isBusy = loading || adapter.pending === true;

  const handleDisable = async () => {
    setLoading(true);
    try {
      await commandMutation.mutateAsync({
        type: "disableAdapter",
        adapter: adapter.name,
      });
    } catch {
      // Error toast handled by mutation onError
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="protocol-card-art min-w-0 border">
      <div className="relative z-2">
        <button
          type="button"
          aria-expanded={expanded}
          className="group/row flex w-full min-w-0 cursor-pointer gap-3 px-4 py-3 text-left transition-colors duration-[var(--miravo-duration-base)] ease-[var(--miravo-ease)] hover:bg-muted/35"
          onClick={() => setExpanded(!expanded)}
        >
          <Icon
            className="mt-0.5 size-5 shrink-0 text-muted-foreground transition-[transform,color] duration-[var(--miravo-duration-base)] ease-[var(--miravo-ease)] group-hover/row:-rotate-[8deg] group-hover/row:scale-[1.08] group-hover/row:text-primary motion-reduce:transition-none motion-reduce:group-hover/row:rotate-0 motion-reduce:group-hover/row:scale-100"
            aria-hidden
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex w-full min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {adapter.enabled && !adapter.pending && metrics?.connected && (
                  <span className="protocol-card-live-dot" aria-hidden />
                )}
                <span className="whitespace-nowrap font-medium tracking-tight">{label}</span>
                <StatusBadge adapter={adapter} />
                {adapter.enabled && !adapter.pending && metrics && (
                  <>
                    <ConnectionBadge metrics={metrics} />
                    {metrics.waitingPrimaryHost ? (
                      <Badge variant="outline" className="gap-1 text-warning">
                        <Activity className="size-3" />
                        Waiting for primary host
                      </Badge>
                    ) : metrics.publishing ? (
                      <Badge variant="outline" className="gap-1 text-success">
                        <Activity className="size-3" />
                        Publishing
                      </Badge>
                    ) : metrics.brokerConnected ? (
                      <Badge variant="outline" className="gap-1 text-warning">
                        Preparing session
                      </Badge>
                    ) : null}
                    {metrics.connected && metrics.health ? (
                      <HealthBadge health={metrics.health} />
                    ) : null}
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {adapter.enabled && metrics && !adapter.pending && (
                  <span className="protocol-card-metric-readout text-muted-foreground">
                    <span className="text-[10px] font-normal uppercase tracking-[0.12em] text-muted-foreground">
                      out
                    </span>{" "}
                    <span className="text-foreground">
                      {formatIntegerCount(metrics.messagesPublished)}
                    </span>
                    <span className="text-muted-foreground"> msgs</span>
                    {metrics.errorsCount > 0 && (
                      <span className="ml-1.5 text-destructive">{metrics.errorsCount} err</span>
                    )}
                  </span>
                )}
                <ChevronDown
                  className={`size-4 shrink-0 text-muted-foreground transition-[transform,color] duration-[var(--miravo-duration-base)] ease-[var(--miravo-ease)] group-hover/row:translate-y-0.5 group-hover/row:text-primary motion-reduce:transition-none motion-reduce:group-hover/row:translate-y-0 ${expanded ? "rotate-180" : ""}`}
                />
              </div>
            </div>
          </div>
        </button>
        {adapter.enabled && !adapter.pending && adapter.endpoint && (
          <div className="flex min-w-0 items-center gap-1 px-4 pb-2 pl-11">
            <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">
              {adapter.endpoint}
            </code>
            <CopyButton value={adapter.endpoint} label="Copy endpoint URL" />
          </div>
        )}
      </div>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="panel"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="protocol-card-art-body border-t">
              {adapter.enabled && metrics ? (
                <>
                  <section
                    className="px-4 pb-4 pt-4"
                    aria-labelledby={`protocol-telemetry-${adapter.name}`}
                  >
                    <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <h4
                        id={`protocol-telemetry-${adapter.name}`}
                        className="blueprint-title shrink-0 text-muted-foreground"
                      >
                        Telemetry
                      </h4>
                      <TransitionNavLink
                        to={`/tags?protocol=${adapter.name}`}
                        className="group/footer-link inline-flex w-full min-h-8 min-w-0 max-w-full shrink-0 items-center justify-start gap-1.5 rounded-[var(--miravo-radius-pill)] border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-xs font-medium leading-tight text-primary transition-colors hover:border-primary/40 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:w-fit"
                      >
                        <span className="whitespace-nowrap">Browse Tags</span>
                        <ArrowRightIcon className="size-3 shrink-0 text-primary transition-transform group-hover/footer-link:translate-x-0.5" />
                      </TransitionNavLink>
                    </div>
                    <MetricsDetail metrics={metrics} />
                  </section>
                  <footer className="protocol-card-art-footer flex flex-col gap-4 border-t border-border/80 px-4 pb-4 pt-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        variant="destructive"
                        size="sm"
                        className="gap-1.5"
                        disabled={commandMutation.isDisabled || isBusy}
                        onClick={handleDisable}
                      >
                        {isBusy ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <PowerOff className="size-3.5" />
                        )}
                        {isBusy ? "Disabling..." : `Disable ${label}`}
                      </Button>
                      {!isBusy && (
                        <span className="text-xs leading-snug text-muted-foreground">
                          Active connections will be dropped.
                        </span>
                      )}
                    </div>
                  </footer>
                </>
              ) : null}
              <ProtocolSettings adapter={adapter} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export { ADAPTER_LABELS, ProtocolCard };
