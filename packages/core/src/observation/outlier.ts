import type { GeneratorContext } from "@miravo/shared";
import type { ObservationEffect, ObservationResult } from "./index.ts";

interface OutlierConfig {
  readonly probability: number;
  readonly magnitude: number;
}

/**
 * Random outlier injection: per-tick chance to add an extreme offset.
 * Value becomes value ± magnitude × scale (additive, not replacement).
 * Quality degrades to "uncertain" when an outlier fires.
 */
export function createOutlierEffect(config: OutlierConfig, scale: number): ObservationEffect {
  const offset = config.magnitude * scale;

  return {
    type: "outlier",
    observe(value: number, context: GeneratorContext): ObservationResult {
      if (context.rng.next() < config.probability) {
        const sign = context.rng.next() < 0.5 ? -1 : 1;
        return {
          value: value + sign * offset,
          quality: "uncertain",
        };
      }
      return { value, quality: "good" };
    },
  };
}
