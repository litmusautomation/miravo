import type { Generator, GeneratorContext, HealthDependentGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createLeafGenerator } from "./leaf.ts";

/**
 * Create a health-dependent generator that delegates to different sub-generators
 * based on the asset's current lifecycle stage. Falls back to the first
 * configured stage if the current stage has no mapping.
 *
 * @throws GeneratorConfigError if no stage definitions are provided.
 */
function createHealthDependentGenerator(
  config: HealthDependentGenerator,
  modelName: string,
  memberName: string,
): Generator {
  const stageGenerators = new Map<string, Generator>();

  for (const [stageName, genConfig] of Object.entries(config.stages)) {
    stageGenerators.set(stageName, createLeafGenerator(genConfig, modelName, memberName));
  }

  if (stageGenerators.size === 0) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      "health-dependent generator has no stage definitions.",
      "Add at least one stage mapping under `generator.stages`.",
    );
  }

  return {
    type: "health-dependent",
    generate(context: GeneratorContext) {
      const generator =
        stageGenerators.get(context.lifecycleStage) ?? stageGenerators.values().next().value;
      if (!generator) {
        throw new GeneratorConfigError(
          memberName,
          modelName,
          "health-dependent generator resolved to no stage generator.",
          "Ensure at least one stage is defined under `generator.stages`.",
        );
      }
      return generator.generate(context);
    },
  };
}

export { createHealthDependentGenerator };
