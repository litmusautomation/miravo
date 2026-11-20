/**
 * Mean-Reverting Noise Generator — Ornstein-Uhlenbeck / AR(1) process.
 *
 * Produces stationary, autocorrelated random noise that drifts naturally but
 * always reverts to a configured mean. This fills the gap between:
 * - White Noise (zero memory, looks speckled, each sample is independent)
 * - Random Walk (infinite memory, variance grows without bound)
 *
 * Mean-reverting noise has finite memory controlled by the time constant `tau`:
 * the tag wanders over a timescale of ~tau seconds, but its long-run variance
 * stays bounded at sigma^2 regardless of how long the simulation runs.
 *
 * Use cases:
 * - Well-controlled process variables that wiggle around a setpoint (reactor pressure, pH)
 * - Ambient conditions with natural variation (temperature, humidity)
 * - Variable readings with correlated measurement noise
 * - Any tag that should look "smooth and realistic" rather than speckled or drifting
 *
 * Formula (exact discrete OU update):
 *   alpha = exp(-dt / tau)
 *   value = mean + alpha * (prev - mean) + sigma * sqrt(1 - alpha^2) * N(0,1)
 *
 * The sqrt(1 - alpha^2) scaling ensures the stationary variance is exactly sigma^2
 * regardless of the tick interval.
 *
 * Uses the seeded RNG from context for deterministic, reproducible output.
 */
import type { Generator, GeneratorContext, MeanRevertingNoiseGenerator } from "@miravo/shared";
import { clampValue, createTickTracker } from "./generator-utils.ts";
import { resolveParamRef } from "./param-ref.ts";

function createMeanRevertingNoiseGenerator(
  config: MeanRevertingNoiseGenerator,
  modelName = "",
): Generator {
  let prev = config.initial_value ?? 0;
  const ticker = createTickTracker();

  return {
    type: "mean-reverting-noise",
    generate(context: GeneratorContext): number {
      const mean = resolveParamRef(config.mean, context.parameters, modelName);

      if (ticker.isFirstCall && config.initial_value === undefined) {
        prev = mean;
      }

      const dt = ticker.tick(context);
      if (dt <= 0) return prev;

      const alpha = Math.exp(-dt / config.tau);
      const noiseScale = Math.sqrt(1 - alpha * alpha);
      let value =
        mean + alpha * (prev - mean) + config.sigma * noiseScale * context.rng.nextGaussian(0, 1);

      value = clampValue(value, config.min, config.max);

      prev = value;
      return value;
    },
  };
}

export { createMeanRevertingNoiseGenerator };
