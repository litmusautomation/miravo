import type { GeneratorContext } from "@miravo/shared";
import type { ObservationResult, StatefulObservationEffect } from "./index.ts";

interface StuckConfig {
  readonly probability: number;
  readonly duration_s: number | readonly [number, number];
  readonly quality: "good" | "uncertain";
}

/**
 * Stuck transmitter: freezes the reported value for `duration_s` simulated seconds.
 * The timestamp is NOT frozen (unlike `gap`), so a quality "good" freeze is a silent failure.
 * The frozen value is the chain value at freeze start, so it includes upstream noise/quantization.
 */
export function createStuckEffect(config: StuckConfig): StatefulObservationEffect {
  let active = false;
  let remainingS = 0;
  let heldValue = 0;

  return {
    type: "stuck",
    observe(value: number, context: GeneratorContext): ObservationResult {
      if (active) {
        remainingS -= context.dt;
        if (remainingS <= 0) {
          active = false;
          return { value, quality: "good" };
        }
        return { value: heldValue, quality: config.quality };
      }

      if (context.rng.next() < config.probability) {
        const [min, max] =
          typeof config.duration_s === "number"
            ? [config.duration_s, config.duration_s]
            : config.duration_s;
        active = true;
        remainingS = min === max ? min : min + (max - min) * context.rng.next();
        heldValue = value;
        return { value: heldValue, quality: config.quality };
      }

      return { value, quality: "good" };
    },
    serialize(): Record<string, unknown> {
      return { active, remainingS, heldValue };
    },
    restore(state: Record<string, unknown>): void {
      if (typeof state["active"] === "boolean") active = state["active"];
      if (typeof state["remainingS"] === "number") remainingS = state["remainingS"];
      if (typeof state["heldValue"] === "number") heldValue = state["heldValue"];
    },
  };
}
