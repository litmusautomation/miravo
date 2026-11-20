import type { CorrelatedGenerator, Generator, GeneratorContext } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

/**
 * Create a correlated generator: value = factor × source^power + offset.
 * Power defaults to 1 (linear). Use power: 2 for quadratic (pump affinity laws).
 *
 * @throws GeneratorConfigError if the source member is missing or non-numeric at generation time.
 *   This usually means the source member is defined after this one in the model's members map.
 */
function createCorrelatedGenerator(
  config: CorrelatedGenerator,
  modelName: string,
  memberName: string,
): Generator {
  const power = config.power ?? 1;

  return {
    type: "correlated",
    generate(context: GeneratorContext): number {
      const sourceValue = context.memberValues.get(config.source);
      if (sourceValue === undefined || typeof sourceValue !== "number") {
        throw new GeneratorConfigError(
          memberName,
          modelName,
          `Correlated source "${config.source}" is missing or non-numeric.`,
          `Ensure member "${config.source}" is defined before "${memberName}" in the model's members map.`,
        );
      }

      const factor = resolveParamRef(config.factor, context.parameters, modelName);
      const offset = resolveParamRef(config.offset, context.parameters, modelName);
      const base = power === 1 ? sourceValue : sourceValue ** power;
      return factor * base + offset;
    },
  };
}

export { createCorrelatedGenerator };
