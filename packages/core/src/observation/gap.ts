import type { GeneratorContext } from "@miravo/shared";
import type { ObservationResult, StatefulObservationEffect } from "./index.ts";

interface GapConfig {
  readonly probability: number;
  readonly duration: number;
}

/**
 * Data dropout / sensor gap: hold last good value for N ticks with bad quality.
 * Timestamp is frozen during the gap so consumers can detect staleness.
 *
 * Delta behavior:
 * - One delta when gap starts (quality changes from good to bad)
 * - No deltas while held (value, quality, timestamp all unchanged)
 * - One delta on recovery (quality returns to good, value resumes)
 */
export function createGapEffect(config: GapConfig): StatefulObservationEffect {
  let active = false;
  let remainingTicks = 0;
  let heldValue = 0;
  let frozenTimestamp: number | undefined;

  return {
    type: "gap",
    observe(value: number, context: GeneratorContext): ObservationResult {
      if (active) {
        remainingTicks--;
        if (remainingTicks <= 0) {
          active = false;
          frozenTimestamp = undefined;
          return { value, quality: "good" };
        }
        return {
          value: heldValue,
          quality: "bad",
          timestamp: frozenTimestamp,
        };
      }

      if (context.rng.next() < config.probability) {
        active = true;
        remainingTicks = config.duration;
        heldValue = value;
        frozenTimestamp = context.simulationTime;
        return {
          value: heldValue,
          quality: "bad",
          timestamp: frozenTimestamp,
        };
      }

      return { value, quality: "good" };
    },
    serialize(): Record<string, unknown> {
      return { active, remainingTicks, heldValue, frozenTimestamp };
    },
    restore(state: Record<string, unknown>): void {
      if (typeof state["active"] === "boolean") active = state["active"];
      if (typeof state["remainingTicks"] === "number") remainingTicks = state["remainingTicks"];
      if (typeof state["heldValue"] === "number") heldValue = state["heldValue"];
      if (typeof state["frozenTimestamp"] === "number") frozenTimestamp = state["frozenTimestamp"];
      else frozenTimestamp = undefined;
    },
  };
}
