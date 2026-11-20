import type { Generator, GeneratorContext, SineGenerator } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

/**
 * Create a sine-wave generator: value = center + amplitude × sin(2π × t / period).
 * The center parameter supports $param references resolved at generation time.
 */
function createSineGenerator(config: SineGenerator, modelName: string): Generator {
  return {
    type: "sine",
    generate(context: GeneratorContext): number {
      const center = resolveParamRef(config.center, context.parameters, modelName);
      return (
        center + config.amplitude * Math.sin((2 * Math.PI * context.simulationTime) / config.period)
      );
    },
  };
}

export { createSineGenerator };
