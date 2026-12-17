import { type EngineRunState, MIRAVO_URL } from "@miravo/shared";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatIntegerCount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type RuntimeConnectionState, useEngineStore } from "@/stores/engine-store";

type ConnectionTone = "success" | "muted" | "warning" | "destructive";

const RECONNECT_DESTRUCTIVE_THRESHOLD_MS = 5_000;

interface ConnectionStyle {
  readonly label: string;
  readonly tone: ConnectionTone;
  readonly pulse: boolean;
}

const CONNECTION_STYLE: Record<RuntimeConnectionState, ConnectionStyle> = {
  booting: { label: "booting", tone: "muted", pulse: true },
  live: { label: "live", tone: "success", pulse: true },
  reconnecting: { label: "reconnecting", tone: "warning", pulse: true },
  resyncing: { label: "resyncing", tone: "muted", pulse: true },
  unauthenticated: { label: "unauthenticated", tone: "destructive", pulse: false },
  fatal: { label: "fatal", tone: "destructive", pulse: false },
};

const TONE_PIP_CLASS: Record<ConnectionTone, string> = {
  success: "bg-success",
  muted: "bg-muted-foreground/60",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

const TONE_TEXT_CLASS: Record<ConnectionTone, string> = {
  success: "text-success",
  muted: "text-muted-foreground",
  warning: "text-warning",
  destructive: "text-destructive",
};

function engineStateChipClass(state: EngineRunState): string {
  switch (state) {
    case "paused":
      return "text-warning";
    case "stopped":
      return "text-destructive";
    case "idle":
      return "text-muted-foreground";
    default:
      return "text-muted-foreground";
  }
}

function formatSimClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatUptime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

function formatEngineStateLabel(state: EngineRunState): string {
  return state.slice(0, 1).toUpperCase() + state.slice(1);
}

function Metric({
  label,
  value,
  description,
  valueClassName,
}: {
  readonly label: string;
  readonly value: string;
  readonly description: string;
  readonly valueClassName?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="inline-flex items-baseline gap-1 whitespace-nowrap rounded-(--miravo-radius-tight) outline-none focus-visible:ring-2 focus-visible:ring-ring" />
        }
      >
        <span className="uppercase tracking-[0.08em] text-muted-foreground">{label}</span>
        <span className={cn("font-mono tabular-nums", valueClassName)}>{value}</span>
      </TooltipTrigger>
      <TooltipContent side="top">
        <span className="block max-w-[16rem] text-[11px] leading-snug">
          <span className="font-medium uppercase tracking-[0.08em]">{label}</span>{" "}
          <span className="text-muted-foreground">— {description}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

function useConnectionStale(connectionState: RuntimeConnectionState, since: number): boolean {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (connectionState !== "reconnecting") return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [connectionState]);
  if (connectionState !== "reconnecting") return false;
  return now - since >= RECONNECT_DESTRUCTIVE_THRESHOLD_MS;
}

function AppFooter() {
  const {
    connectionState,
    connectionStateSince,
    simulationTime,
    tick,
    speedMultiplier,
    uptimeMs,
    engineState,
  } = useEngineStore(
    useShallow((s) => ({
      connectionState: s.connectionState,
      connectionStateSince: s.connectionStateSince,
      simulationTime: s.simulationTime,
      tick: s.tick,
      speedMultiplier: s.speedMultiplier,
      uptimeMs: s.uptimeMs,
      engineState: s.engineState,
    })),
  );

  const escalated = useConnectionStale(connectionState, connectionStateSince);
  const base = CONNECTION_STYLE[connectionState] ?? CONNECTION_STYLE.booting;
  const conn: ConnectionStyle = escalated ? { ...base, tone: "destructive" } : base;

  return (
    <footer className="flex w-full min-w-0 shrink-0 flex-nowrap items-center gap-2 bg-chrome px-3 py-2 text-[10px] text-muted-foreground md:px-4">
      <SidebarTrigger className="shrink-0 md:hidden" />
      <a
        href={MIRAVO_URL}
        target="_blank"
        rel="noreferrer"
        className="shrink-0 whitespace-nowrap text-muted-foreground no-underline outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        Powered by Miravo
      </a>
      <div className="flex min-h-0 min-w-0 flex-1 flex-nowrap items-center justify-end gap-x-2 overflow-x-auto no-scrollbar *:shrink-0 sm:gap-x-3">
        <div className="max-sm:hidden sm:contents">
          <Metric
            label="sim"
            value={formatSimClock(simulationTime)}
            description="Simulated time inside the engine. Advances with the speed multiplier — at ×10 it runs ten times faster than uptime."
          />
          <span className="text-muted-foreground/40" aria-hidden>
            ·
          </span>
          <Metric
            label="tick"
            value={formatIntegerCount(tick)}
            description="Total number of factory steps executed since the engine started. Each tick recomputes every asset, fault, and tag."
          />
        </div>
        {speedMultiplier !== 1 && (
          <>
            <span className="text-muted-foreground/40 max-sm:hidden sm:inline" aria-hidden>
              ·
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex shrink-0 items-baseline whitespace-nowrap rounded-(--miravo-radius-tight) font-mono tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                }
              >
                ×{speedMultiplier}
              </TooltipTrigger>
              <TooltipContent side="top">
                <span className="block max-w-[16rem] text-[11px] leading-snug">
                  <span className="font-medium uppercase tracking-[0.08em]">speed</span>{" "}
                  <span className="text-muted-foreground">
                    — sim clock runs {speedMultiplier}× faster than wall-clock uptime.
                  </span>
                </span>
              </TooltipContent>
            </Tooltip>
          </>
        )}
        <span
          className={cn(
            "text-muted-foreground/40",
            speedMultiplier === 1 ? "max-sm:hidden sm:inline" : "inline",
          )}
          aria-hidden
        >
          ·
        </span>
        <Metric
          label="uptime"
          value={formatUptime(uptimeMs)}
          description="Wall-clock time the engine process has been running. Real seconds, independent of factory speed."
        />
        <span className="text-muted-foreground/40" aria-hidden>
          ·
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                to="/control"
                aria-label={`Open Control — engine ${engineState}`}
                className="inline-flex min-w-0 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-(--miravo-radius-tight) text-inherit no-underline outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            }
          >
            {conn.pulse ? (
              <span
                aria-hidden
                className="relative flex size-1.5 shrink-0 items-center justify-center"
              >
                <span
                  className={cn(
                    "absolute inline-flex h-full w-full animate-ping rounded-full opacity-75",
                    TONE_PIP_CLASS[conn.tone],
                  )}
                />
                <span
                  className={cn(
                    "relative inline-flex size-1.5 rounded-full",
                    TONE_PIP_CLASS[conn.tone],
                  )}
                />
              </span>
            ) : (
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", TONE_PIP_CLASS[conn.tone])}
              />
            )}
            {connectionState !== "live" && (
              <span
                className={cn(
                  "font-medium uppercase tracking-[0.08em]",
                  TONE_TEXT_CLASS[conn.tone],
                )}
              >
                {conn.label}
              </span>
            )}
            {engineState && engineState !== "running" && (
              <span
                className={cn(
                  "font-medium uppercase tracking-[0.08em]",
                  engineStateChipClass(engineState),
                )}
              >
                · {engineState}
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent side="top">
            <span className="block max-w-[16rem] text-[11px] leading-snug">
              <span className="font-medium uppercase tracking-[0.08em]">engine</span>{" "}
              <span className="text-muted-foreground">— {formatEngineStateLabel(engineState)}</span>
            </span>
          </TooltipContent>
        </Tooltip>
      </div>
    </footer>
  );
}

export { AppFooter };
