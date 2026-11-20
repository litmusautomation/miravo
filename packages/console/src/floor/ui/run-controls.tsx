import { PauseIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const SPEEDS = [1, 2, 5, 10] as const;

function RunControls({ speed }: { readonly speed: number }) {
  const engineState = useEngineStore((s) => s.engineState);
  const command = useEngineCommandMutation();
  const paused = engineState === "paused";
  const known = (SPEEDS as readonly number[]).includes(speed);

  const setSpeed = (multiplier: number) => {
    if (multiplier === speed) return;
    void command
      .mutateAsync({ type: "setSpeed", multiplier })
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.floor.state() }))
      .catch(() => {});
  };

  return (
    <div className="flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={command.isDisabled || (engineState !== "running" && !paused)}
        onClick={() => command.mutate({ type: paused ? "resume" : "pause" })}
        className="w-24 gap-1.5"
      >
        {paused ? (
          <PlayIcon className="size-3.5" aria-hidden />
        ) : (
          <PauseIcon className="size-3.5" aria-hidden />
        )}
        {paused ? "Resume" : "Pause"}
      </Button>
      <fieldset
        aria-label="Simulation speed"
        disabled={command.isDisabled}
        className="flex h-8 items-center gap-0.5 rounded-[var(--miravo-radius-stadium-sm)] border border-border/70 p-0.5"
      >
        {SPEEDS.map((s) => (
          <SpeedButton key={s} value={s} active={s === speed} onSelect={setSpeed} />
        ))}
        {known ? null : <SpeedButton value={speed} active onSelect={setSpeed} />}
      </fieldset>
    </div>
  );
}

function SpeedButton({
  value,
  active,
  onSelect,
}: {
  readonly value: number;
  readonly active: boolean;
  readonly onSelect: (value: number) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() => onSelect(value)}
      className={cn(
        "disabled:cursor-not-allowed disabled:opacity-50 h-full min-w-9 rounded-[var(--miravo-radius-tight)] px-2 font-mono text-[11px] tabular-nums outline-none transition-colors",
        "text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        active && "bg-secondary text-foreground",
      )}
    >
      {value}×
    </button>
  );
}

export { RunControls };
