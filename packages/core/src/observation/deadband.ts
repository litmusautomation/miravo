import type { GeneratorContext } from "@miravo/shared";
import type { ObservationResult, StatefulObservationEffect } from "./index.ts";

/**
 * Report-by-exception deadband: holds the last reported value until the process value
 * moves strictly more than `band` away from it, then reports the new value.
 * Held ticks repeat the same value and quality, so the scheduler emits no delta for them.
 */
export function createDeadbandEffect(band: number): StatefulObservationEffect {
  let reported: number | undefined;

  return {
    type: "deadband",
    observe(value: number, _context: GeneratorContext): ObservationResult {
      if (reported === undefined || Math.abs(value - reported) > band) {
        reported = value;
      }
      return { value: reported, quality: "good" };
    },
    serialize(): Record<string, unknown> {
      return { reported };
    },
    restore(state: Record<string, unknown>): void {
      const saved = state["reported"];
      reported = typeof saved === "number" && Number.isFinite(saved) ? saved : undefined;
    },
  };
}
