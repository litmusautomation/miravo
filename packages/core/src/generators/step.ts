import type { Generator, GeneratorContext, StepGenerator } from "@miravo/shared";

function createStepGenerator(config: StepGenerator): Generator {
  return {
    type: "step",
    generate(context: GeneratorContext): number {
      const index = Math.floor(context.simulationTime / config.interval) % config.values.length;
      const value = config.values[index];
      return value ?? config.values[0] ?? 0;
    },
  };
}

export { createStepGenerator };
