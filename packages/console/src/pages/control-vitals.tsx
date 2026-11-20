import { InfoIcon, PauseIcon, PlayIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { BLUEPRINT_PRIMARY_CARD_SHELL } from "@/lib/blueprint-card-classes";
import { formatIntegerCount, formatLargeIntegerCount } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SetSpeedSchema, validate } from "@/lib/validation";
import { useEngineStore } from "@/stores/engine-store";

function formatUptime(ms: number) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function formatSimulatedSeconds(sec: number) {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const s = Math.floor(sec);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (d > 0) {
    if (h > 0) return `${d}d ${h}h`;
    if (m > 0) return `${d}d ${m}m`;
    return `${d}d`;
  }
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

function TpsSparkline({ data }: { data: ReadonlyArray<{ tps: number }> }) {
  const result = useMemo(() => {
    if (data.length < 2) return null;
    const width = 200;
    const height = 32;
    const padding = 2;
    const values = data.map((d) => d.tps);
    const max = Math.max(...values, 0.1);
    const min = Math.min(...values, 0);
    const range = max - min || 1;
    const points = values
      .map((v, i) => {
        const x = (i / (values.length - 1)) * width;
        const y = padding + (1 - (v - min) / range) * (height - padding * 2);
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    return { points, min, max };
  }, [data]);

  if (!result) {
    return (
      <div className="flex h-8 items-center text-[10px] text-muted-foreground">Collecting...</div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <svg
        viewBox="0 0 200 32"
        className="h-8 w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label="TPS trend sparkline"
      >
        <line
          x1="0"
          y1="10.7"
          x2="200"
          y2="10.7"
          stroke="currentColor"
          strokeWidth="0.5"
          strokeDasharray="3,2"
          className="text-border"
        />
        <line
          x1="0"
          y1="21.3"
          x2="200"
          y2="21.3"
          stroke="currentColor"
          strokeWidth="0.5"
          strokeDasharray="3,2"
          className="text-border"
        />
        <path d={result.points} fill="none" stroke="var(--primary)" strokeWidth="1.5" />
      </svg>
      <div className="flex justify-between text-[9px] text-muted-foreground">
        <span>60s ago · {result.min.toFixed(1)}</span>
        <span>{result.max.toFixed(1)} · now</span>
      </div>
    </div>
  );
}

const STATE_COLORS: Record<string, string> = {
  running: "bg-success",
  paused: "bg-warning",
  idle: "bg-muted-foreground",
  stopped: "bg-destructive",
};

function StateIndicator({ state }: { state: string }) {
  const color = STATE_COLORS[state] ?? "bg-muted-foreground";
  const isRunning = state === "running";

  return (
    <div className="flex items-center gap-2.5">
      <div className="relative flex items-center justify-center">
        <span className={`size-2.5 rounded-full ${color}`} />
        {isRunning && (
          <span className={`absolute size-2.5 animate-ping rounded-full ${color} opacity-40`} />
        )}
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={state}
          initial={{ opacity: 0, y: -5 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 5 }}
          transition={{ type: "spring", stiffness: 500, damping: 30 }}
          className="font-mono text-lg font-bold uppercase tracking-wider"
        >
          {state}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

function VitalSectionTitle({
  label,
  tooltip,
  tooltipClassName,
}: {
  label: string;
  tooltip: ReactNode;
  tooltipClassName?: string;
}) {
  return (
    <div className="inline-flex w-fit min-w-0 max-w-full items-center gap-1">
      <span className="blueprint-title min-w-0 shrink text-[11px] leading-tight text-muted-foreground">
        {label}
      </span>
      <Tooltip>
        <TooltipTrigger
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-[var(--miravo-radius-tight)] border-0 bg-transparent p-0 text-muted-foreground shadow-none outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          render={<button type="button" />}
          aria-label={`About ${label}`}
        >
          <InfoIcon className="size-3" aria-hidden />
        </TooltipTrigger>
        <TooltipContent side="top" className={cn("max-w-xs", tooltipClassName)}>
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

function RunStateControl() {
  const { engineState, connectionState } = useEngineStore(
    useShallow((s) => ({ engineState: s.engineState, connectionState: s.connectionState })),
  );
  const commandMutation = useEngineCommandMutation();
  const controlsReady = connectionState === "live";
  const canToggle = controlsReady && (engineState === "running" || engineState === "paused");

  return (
    <div className="flex flex-col gap-2">
      <VitalSectionTitle
        label="Run state"
        tooltip={
          <p className="text-[11px] leading-snug">
            Whether the scheduler is running, paused, idle, or stopped. Pause freezes simulated
            time; resume continues from the same tick.
          </p>
        }
      />
      <StateIndicator state={engineState} />
      {canToggle && (
        <div className="mt-1 flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={engineState === "paused" ? "default" : "outline"}
            className={cn(
              "h-8 min-h-11 w-fit touch-manipulation gap-1.5 px-3 text-xs sm:min-h-8",
              engineState === "running" &&
                "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20 hover:text-warning focus-visible:border-warning/50 focus-visible:ring-warning/25 border-warning/35",
            )}
            onClick={() =>
              commandMutation.mutate({ type: engineState === "paused" ? "resume" : "pause" })
            }
          >
            {engineState === "paused" ? (
              <PlayIcon className="size-3" />
            ) : (
              <PauseIcon className="size-3" />
            )}
            {engineState === "paused" ? "Resume" : "Pause"}
          </Button>
        </div>
      )}
    </div>
  );
}

function SpeedControl() {
  const { speedMultiplier: currentSpeed, connectionState } = useEngineStore(
    useShallow((s) => ({ speedMultiplier: s.speedMultiplier, connectionState: s.connectionState })),
  );
  const commandMutation = useEngineCommandMutation();
  const [speedInput, setSpeedInput] = useState(String(currentSpeed));
  const controlsReady = connectionState === "live";

  useEffect(() => {
    setSpeedInput(String(currentSpeed));
  }, [currentSpeed]);

  return (
    <div className="flex flex-col gap-2">
      <VitalSectionTitle
        label="Speed"
        tooltip={
          <p className="text-[11px] leading-snug">
            Runs the factory at this multiple of real time. 1× is real time; higher values speed up
            the model. Change it with the field and Set.
          </p>
        }
      />
      <span className="w-fit font-mono text-lg font-bold tabular-nums">{currentSpeed}x</span>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2">
        <Label htmlFor="speed-multiplier" className="sr-only">
          Speed multiplier
        </Label>
        <Input
          id="speed-multiplier"
          type="number"
          value={speedInput}
          onChange={(e) => setSpeedInput(e.target.value)}
          className="h-8 min-h-11 w-[4.75rem] touch-manipulation font-mono text-xs tabular-nums sm:min-h-8"
          min="1"
          max="1000"
          disabled={!controlsReady}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 min-h-11 touch-manipulation px-3 text-xs sm:min-h-8"
          disabled={!controlsReady}
          onClick={() => {
            const data = validate(SetSpeedSchema, { multiplier: Number(speedInput) });
            if (data) commandMutation.mutate({ type: "setSpeed", multiplier: data.multiplier });
          }}
        >
          Set
        </Button>
      </div>
    </div>
  );
}

function EngineVitals() {
  const { tick, simulationTime, tps, tpsHistory, uptimeMs, assetCount, memberValueCount } =
    useEngineStore(
      useShallow((s) => ({
        tick: s.tick,
        simulationTime: s.simulationTime,
        tps: s.tps,
        tpsHistory: s.tpsHistory,
        uptimeMs: s.uptimeMs,
        assetCount: s.assetCount,
        memberValueCount: s.memberValueCount,
      })),
    );

  return (
    <div className={cn(BLUEPRINT_PRIMARY_CARD_SHELL, "px-4 py-3")}>
      <header className="mb-3 border-b border-border/60 pb-2">
        <h2 className="font-heading text-sm font-semibold tracking-tight text-foreground">
          Engine vitals
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Scheduler, speed, cycle count, and throughput for this session.
        </p>
      </header>
      <div className="grid min-w-0 grid-cols-2 gap-3 @2xl/main:gap-4 @3xl/main:grid-cols-3 @5xl/main:grid-cols-6">
        <RunStateControl />
        <SpeedControl />
        <div className="flex flex-col gap-2">
          <VitalSectionTitle
            label="Cycle"
            tooltipClassName="flex flex-col items-start gap-2 text-left"
            tooltip={
              <>
                <p className="text-[11px] leading-snug">
                  <span className="font-medium">Cycle</span> compares simulated progress with wall
                  time: how many steps ran, how much model time advanced, and how long this session
                  has been open.
                </p>
                <p className="text-[11px] leading-snug">
                  The number is <span className="font-medium">tick</span> count — completed
                  scheduler steps since this run. Each tick refreshes the plant model and live tags.
                </p>
                <p className="text-[11px] leading-snug">
                  <span className="font-medium">Sim</span> is simulated elapsed time. Each tick adds
                  (tick interval × speed) to this clock. Generators, lifecycle, and in-model
                  timestamps use Sim, not your system clock. It stops advancing while paused.
                </p>
                <p className="text-[11px] leading-snug">
                  <span className="font-medium">Real</span> is wall-clock uptime since the run
                  started (real time).
                </p>
              </>
            }
          />
          <span className="w-fit font-mono text-lg font-bold tabular-nums">
            {formatIntegerCount(tick)}
          </span>
          <div className="mt-1 flex w-full min-w-0 flex-col gap-0.5 leading-tight">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="w-10 shrink-0 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                Sim
              </span>
              <span className="min-w-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                {formatSimulatedSeconds(simulationTime)}
              </span>
            </div>
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="w-10 shrink-0 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                Real
              </span>
              <span className="min-w-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                {formatUptime(uptimeMs)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <VitalSectionTitle
            label="Throughput"
            tooltip={
              <p className="text-[11px] leading-snug">
                Ticks per second: how fast the engine is stepping. Rises and falls with workload,
                speed setting, and CPU headroom.
              </p>
            }
          />
          <span className="w-fit font-mono text-lg font-bold tabular-nums">
            {tps.toFixed(1)} tps
          </span>
          <span className="mt-1 text-[10px] text-muted-foreground">
            {assetCount} inst · {formatLargeIntegerCount(memberValueCount)} tags
          </span>
        </div>

        <div className="col-span-2 flex flex-col gap-2">
          <VitalSectionTitle
            label="TPS Trend"
            tooltip={
              <p className="text-[11px] leading-snug">
                Recent ticks-per-second samples over about the last minute. Flat or noisy lines
                usually mean load or speed changes.
              </p>
            }
          />
          <TpsSparkline data={tpsHistory} />
        </div>
      </div>
    </div>
  );
}

export { EngineVitals };
