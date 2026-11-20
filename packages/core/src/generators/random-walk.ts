import type { Generator, GeneratorContext, RandomWalkGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";

/**
 * Create a bounded random-walk (Brownian motion) generator.
 * Each step: value += random(0..step) × sqrt(dt) × direction, clamped to [min, max].
 * The square-root scaling keeps Brownian variance proportional to simulated time.
 * Starts at the midpoint of the range.
 *
 * @throws GeneratorConfigError if min >= max.
 */
function createRandomWalkGenerator(
  config: RandomWalkGenerator,
  modelName: string,
  memberName: string,
): Generator {
  if (config.min >= config.max) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      `Random-walk min (${config.min}) must be less than max (${config.max}).`,
      "Set min < max in the generator config. Example: min: 0, max: 100.",
    );
  }
  let currentValue: number | undefined;

  return {
    type: "random-walk",
    generate(context: GeneratorContext): number {
      if (currentValue === undefined) {
        currentValue = (config.min + config.max) / 2;
      }

      const direction = context.rng.next() < 0.5 ? -1 : 1;
      currentValue =
        currentValue + context.rng.next() * config.step * Math.sqrt(context.dt) * direction;
      currentValue = Math.max(config.min, Math.min(config.max, currentValue));

      return currentValue;
    },
  };
}

export { createRandomWalkGenerator };
