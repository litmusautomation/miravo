import type { GeneratorContext } from "@miravo/shared";
import type { ObservationResult, StatefulObservationEffect } from "./index.ts";

interface DriftConfig {
  readonly tau: number;
  readonly sigma: number;
}

/**
 * AR(1) / Ornstein-Uhlenbeck additive drift.
 * Produces stationary, autocorrelated sensor drift that wanders over timescale τ
 * with variance bounded at σ² × scale².
 *
 * Formula: drift = alpha × prev_drift + sigma_step × N(0,1)
 *   where alpha = exp(-dt / tau), sigma_step = sigma × scale × sqrt(1 - alpha²)
 */
export function createDriftEffect(config: DriftConfig, scale: number): StatefulObservationEffect {
  const sigma = config.sigma * scale;
  let driftValue = 0;

  return {
    type: "drift",
    observe(value: number, context: GeneratorContext): ObservationResult {
      const alpha = Math.exp(-context.dt / config.tau);
      const sigmaStep = sigma * Math.sqrt(1 - alpha * alpha);
      driftValue = alpha * driftValue + sigmaStep * context.rng.nextGaussian(0, 1);
      return {
        value: value + driftValue,
        quality: "good",
      };
    },
    serialize(): Record<string, unknown> {
      return { driftValue };
    },
    restore(state: Record<string, unknown>): void {
      if (typeof state["driftValue"] === "number" && Number.isFinite(state["driftValue"])) {
        driftValue = state["driftValue"];
      }
    },
  };
}
