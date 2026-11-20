import type { Generator, GeneratorContext, NoiseGenerator } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

/**
 * Create a Gaussian noise generator: value = center + N(0, stddev).
 * The center parameter supports $param references resolved at generation time.
 */
function createNoiseGenerator(config: NoiseGenerator, modelName: string): Generator {
  return {
    type: "noise",
    generate(context: GeneratorContext): number {
      const center = resolveParamRef(config.center, context.parameters, modelName);
      return center + context.rng.nextGaussian(0, config.stddev);
    },
  };
}

export { createNoiseGenerator };
