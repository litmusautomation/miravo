/**
 * Weighted Sum Mixer Generator — Linear combination of multiple sources.
 *
 * Produces value = bias + sum(weight_i * source_i) where each source can be
 * a member reference, parameter reference, or inline nested generator. This
 * is a compositional primitive for building multi-component tags without
 * needing an expression engine.
 *
 * Use cases:
 * - Motor current: base load + electrical ripple (sine) + thermal drift (mean-reverting-noise)
 * - Composite variable: blend of multiple physical inputs with different weights
 * - Tag mixing: combine a clean tag with structured noise components
 * - Feedforward control: weighted sum of multiple process variables
 *
 * The mixer itself is stateless — all state lives in the sub-generators.
 * Sub-generators are created once at initialization and maintain their own
 * independent state across ticks (e.g., a mean-reverting-noise sub-generator
 * keeps its own prev value).
 *
 * Formula:
 *   value = bias + sum(terms[i].weight * resolveInput(terms[i].input))
 *
 * A single term with weight 1.0 and bias 0.0 acts as a pass-through wrapper.
 */
import type { Generator, GeneratorContext, WeightedSumGenerator } from "@miravo/shared";
import { clampValue } from "./generator-utils.ts";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";
import type { ResolvedGeneratorInput } from "./resolve-input.ts";
import { resolveInput } from "./resolve-input.ts";

interface ResolvedTerm {
  weight: number | string;
  input: ResolvedGeneratorInput;
  subGen: Generator | undefined;
}

function createWeightedSumGenerator(
  config: WeightedSumGenerator,
  modelName = "",
  memberName = "",
): Generator {
  const resolvedTerms: ResolvedTerm[] = config.terms.map((term) => {
    const subGen =
      "generator" in term.input && term.input.generator
        ? createGenerator(term.input.generator, modelName, memberName)
        : undefined;
    return { weight: term.weight, input: term.input, subGen };
  });

  return {
    type: "weighted-sum",
    generate(context: GeneratorContext): number {
      let value = resolveParamRef(config.bias, context.parameters, modelName);

      for (const term of resolvedTerms) {
        const inputVal = resolveInput(term.input, context, term.subGen, { modelName, memberName });
        const weight = resolveParamRef(term.weight, context.parameters, modelName);
        value += weight * inputVal;
      }

      const min =
        config.min === null ? null : resolveParamRef(config.min, context.parameters, modelName);
      const max =
        config.max === null ? null : resolveParamRef(config.max, context.parameters, modelName);
      return clampValue(value, min, max);
    },
  };
}

export { createWeightedSumGenerator };
