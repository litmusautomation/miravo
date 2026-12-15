import type { EventBus, MiravoEvents } from "@miravo/core";

export interface TickProgressClock {
  readonly lastProgressAt: () => number;
  readonly dispose: () => void;
}

/**
 * The time of the last tick, for stall detection. Entering `running` (start or resume) restarts
 * the clock, so time spent paused or stopped never reads as a stalled tick loop.
 */
export function trackTickProgress(bus: EventBus): TickProgressClock {
  let last = performance.now();
  const onTick = (): void => {
    last = performance.now();
  };
  const onState = (event: MiravoEvents["engine:state-changed"]): void => {
    if (event.to === "running") last = performance.now();
  };
  bus.on("tick:complete", onTick);
  bus.on("engine:state-changed", onState);
  return {
    lastProgressAt: () => last,
    dispose: () => {
      bus.off("tick:complete", onTick);
      bus.off("engine:state-changed", onState);
    },
  };
}
