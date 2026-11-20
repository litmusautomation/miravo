import type { GeneratorContext } from "@miravo/shared";
import type { ObservationResult, StatefulObservationEffect } from "./index.ts";

interface NoiseBurstConfig {
  readonly probability: number;
  readonly duration: number;
  readonly strength: number;
}

/**
 * Burst noise: probabilistic activation of high-amplitude Gaussian for N ticks.
 * Models intermittent interference (welding, motor starts, relay switching).
 * Quality degrades to "uncertain" while burst is active.
 */
export function createNoiseBurstEffect(
  config: NoiseBurstConfig,
  scale: number,
): StatefulObservationEffect {
  const stddev = config.strength * scale;
  let active = false;
  let remainingTicks = 0;

  return {
    type: "noise_burst",
    observe(value: number, context: GeneratorContext): ObservationResult {
      if (active) {
        remainingTicks--;
        if (remainingTicks <= 0) {
          active = false;
          return { value, quality: "good" };
        }
        return {
          value: value + context.rng.nextGaussian(0, stddev),
          quality: "uncertain",
        };
      }

      if (context.rng.next() < config.probability) {
        active = true;
        remainingTicks = config.duration;
        return {
          value: value + context.rng.nextGaussian(0, stddev),
          quality: "uncertain",
        };
      }

      return { value, quality: "good" };
    },
    serialize(): Record<string, unknown> {
      return { active, remainingTicks };
    },
    restore(state: Record<string, unknown>): void {
      if (typeof state["active"] === "boolean") active = state["active"];
      if (typeof state["remainingTicks"] === "number") remainingTicks = state["remainingTicks"];
    },
  };
}
