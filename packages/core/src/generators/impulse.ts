import type { Generator, GeneratorContext, ImpulseGenerator } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";

/**
 * Create an impulse (transient event) generator.
 * At rest outputs baseline. On trigger outputs amplitude with optional exponential decay.
 * Either rate_per_hour (random) or interval (periodic), not both.
 */
function createImpulseGenerator(config: ImpulseGenerator): Generator {
  if (config.rate_per_hour === undefined && config.interval === undefined) {
    throw new MiravoError(
      "Impulse generator requires either rate_per_hour or interval.",
      "Add rate_per_hour: 36 or interval: 60 (simulated seconds between triggers).",
    );
  }
  if (config.rate_per_hour !== undefined && config.interval !== undefined) {
    throw new MiravoError(
      "Impulse generator cannot have both rate_per_hour and interval.",
      "Remove one: use rate_per_hour for random triggers, or interval for periodic triggers.",
    );
  }
  let active = false;
  let secondsIntoImpulse = 0;
  let lastTriggerTime = -Infinity;

  return {
    type: "impulse",
    generate(context: GeneratorContext): number {
      if (active) {
        secondsIntoImpulse += context.dt;
        if (secondsIntoImpulse >= config.duration_s) {
          active = false;
          return config.baseline;
        }
        const decayFactor = config.decay !== undefined ? config.decay ** secondsIntoImpulse : 1;
        return config.baseline + config.amplitude * decayFactor;
      }

      let shouldTrigger = false;

      if (config.interval !== undefined) {
        if (context.simulationTime - lastTriggerTime >= config.interval) {
          shouldTrigger = true;
        }
      } else if (config.rate_per_hour !== undefined) {
        const probability = -Math.expm1((-config.rate_per_hour * context.dt) / 3600);
        if (context.rng.next() < probability) {
          shouldTrigger = true;
        }
      }

      if (shouldTrigger) {
        active = true;
        secondsIntoImpulse = 0;
        lastTriggerTime = context.simulationTime;
        return config.baseline + config.amplitude;
      }

      return config.baseline;
    },
  };
}

export { createImpulseGenerator };
