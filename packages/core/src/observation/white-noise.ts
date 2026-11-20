import type { GeneratorContext } from "@miravo/shared";
import type { ObservationEffect, ObservationResult } from "./index.ts";

interface WhiteNoiseConfig {
  readonly strength: number;
}

/** Gaussian white noise: value + N(0, strength × scale). */
export function createWhiteNoiseEffect(config: WhiteNoiseConfig, scale: number): ObservationEffect {
  const stddev = config.strength * scale;

  return {
    type: "white_noise",
    observe(value: number, context: GeneratorContext): ObservationResult {
      return {
        value: value + context.rng.nextGaussian(0, stddev),
        quality: "good",
      };
    },
  };
}
