import { ArrowRightIcon, BookOpenIcon, PlugZapIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import {
  ConsolePanel,
  PANEL_FOOTER_LINK_CLASS,
  PillLabel,
  StatusPill,
} from "@/components/console-panel";
import { CopyButton } from "@/components/copy-button";
import { ADAPTER_LABELS } from "@/components/protocol-card";
import { MIRAVO_DOCS_URL } from "@/lib/docs";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

function FactoryConnectPanel() {
  const { adapters, metrics } = useEngineStore(
    useShallow((s) => ({ adapters: s.availableAdapters, metrics: s.adapterMetrics })),
  );
  const serving = adapters.filter((a) => a.enabled && !a.pending);
  const off = adapters.filter((a) => !serving.includes(a));
  const clientsOf = (name: string) =>
    metrics.find((m) => m.name === name)?.metrics.clients?.active ?? 0;
  const totalClients = serving.reduce((n, a) => n + clientsOf(a.name), 0);

  return (
    <ConsolePanel
      id="connect"
      icon={PlugZapIcon}
      title="Connect"
      description="Point a client here to read live values."
      aside={
        <StatusPill tone={totalClients > 0 ? "live" : serving.length > 0 ? "idle" : "off"}>
          <span className="mr-1.5 font-mono font-semibold tabular-nums text-foreground">
            {totalClients}
          </span>
          <PillLabel>{totalClients === 1 ? "client" : "clients"}</PillLabel>
        </StatusPill>
      }
      bodyClassName="gap-2"
      footer={
        <>
          <Link to="/control" className={PANEL_FOOTER_LINK_CLASS}>
            Configure protocols
            <ArrowRightIcon className="size-3" aria-hidden />
          </Link>
          <a
            href={`${MIRAVO_DOCS_URL}/protocols`}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(PANEL_FOOTER_LINK_CLASS, "ml-auto")}
          >
            <BookOpenIcon className="size-3" aria-hidden />
            Protocol docs
          </a>
        </>
      }
    >
      {serving.length === 0 && (
        <p className="text-xs text-muted-foreground">No protocol is serving yet.</p>
      )}
      {serving.map((a) => {
        const clients = clientsOf(a.name);
        const label = ADAPTER_LABELS[a.name] ?? a.name;
        return (
          <div
            key={a.name}
            className="flex min-w-0 flex-col gap-1 rounded-[var(--miravo-radius-stadium-sm)] border border-muted-foreground/20 bg-background/40 px-3 py-2.5 transition-colors hover:border-muted-foreground/25"
          >
            <div className="flex items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  clients > 0 ? "bg-success" : "bg-muted-foreground/55",
                )}
              />
              <span className="text-sm font-medium tracking-tight">{label}</span>
              <span className="ml-auto font-mono text-[11px] text-muted-foreground">
                <span className={clients > 0 ? "text-foreground" : undefined}>{clients}</span>{" "}
                connected
              </span>
            </div>
            {a.endpoint && (
              <div className="flex min-w-0 items-center gap-1 pl-3.5">
                <code className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                  {a.endpoint}
                </code>
                <CopyButton value={a.endpoint} label={`Copy ${label} endpoint`} />
              </div>
            )}
          </div>
        );
      })}
      {off.length > 0 && (
        <p className="pt-1 text-xs text-muted-foreground">
          {off.map((a) => ADAPTER_LABELS[a.name] ?? a.name).join(", ")}{" "}
          {off.length === 1 ? "is" : "are"} off.
        </p>
      )}
    </ConsolePanel>
  );
}

export { FactoryConnectPanel };
