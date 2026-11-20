import type { AdapterHealthSnapshot } from "./types.ts";

/** Number of consecutive pressured ticks before state becomes "saturated". */
const DEFAULT_SATURATION_THRESHOLD = 5;

type HealthState = AdapterHealthSnapshot["state"];

interface HealthTransition {
  readonly previous: HealthState;
  readonly current: HealthState;
  readonly changed: boolean;
}

/**
 * Tracks adapter health state from drain-cycle results.
 * Call `update()` at the end of each drain cycle with the pending work count
 * and number of items completed. The tracker derives a compact health state
 * that adapters include in their metrics.
 */
class HealthTracker {
  readonly #threshold: number;
  #pressuredTicks = 0;
  #state: HealthState = "healthy";
  #pendingWorkCount = 0;
  #completedLastTick = 0;

  constructor(threshold = DEFAULT_SATURATION_THRESHOLD) {
    this.#threshold = threshold;
  }

  /**
   * Update health state after a drain cycle.
   * Returns transition info so the caller can emit logs on state changes.
   */
  update(pendingWorkCount: number, completedThisTick: number): HealthTransition {
    const previous = this.#state;
    this.#pendingWorkCount = pendingWorkCount;
    this.#completedLastTick = completedThisTick;

    if (pendingWorkCount === 0) {
      this.#pressuredTicks = 0;
      this.#state = "healthy";
    } else {
      this.#pressuredTicks++;
      this.#state = this.#pressuredTicks >= this.#threshold ? "saturated" : "busy";
    }

    return { previous, current: this.#state, changed: previous !== this.#state };
  }

  snapshot(): AdapterHealthSnapshot {
    return {
      state: this.#state,
      pendingWorkCount: this.#pendingWorkCount,
      completedLastTick: this.#completedLastTick,
    };
  }
}

interface HealthWarnBus {
  emit(type: "engine:warn", event: { readonly message: string; readonly context: string }): void;
}

/**
 * Emit engine:warn events when health state transitions to saturated or recovers.
 * Shared across protocol adapters to avoid duplicating the transition logging pattern.
 */
function emitHealthTransition(
  bus: HealthWarnBus | null | undefined,
  adapterName: string,
  transition: HealthTransition,
  tracker: HealthTracker,
): void {
  if (!bus || !transition.changed) return;
  if (transition.current === "saturated") {
    const snap = tracker.snapshot();
    bus.emit("engine:warn", {
      message: `${adapterName} saturated: Pending=${snap.pendingWorkCount} Completed=${snap.completedLastTick}`,
      context: `${adapterName}:saturated`,
    });
  } else if (transition.current === "healthy" && transition.previous !== "healthy") {
    bus.emit("engine:warn", {
      message: `${adapterName} recovered: Pending=0 Completed=0`,
      context: `${adapterName}:recovered`,
    });
  }
}

export type { HealthTransition };
export { DEFAULT_SATURATION_THRESHOLD, emitHealthTransition, HealthTracker };
