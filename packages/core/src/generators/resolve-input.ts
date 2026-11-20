import type { Generator, GeneratorContext } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";

/**
 * Input reference type accepted by resolveInput. Matches the Zod-inferred shape
 * from GeneratorInputSchema (where z.lazy produces an optional `generator` field).
 *
 * At runtime, exactly one of member/previous_member/param/port/generator will be present — this is
 * enforced by the Zod schema validation at config load time.
 */
export type ResolvedGeneratorInput =
  | { member: string }
  | { previous_member: string }
  | { param: string }
  | { port: string }
  | { generator?: unknown };

interface ResolveInputErrorContext {
  readonly memberName: string;
  readonly modelName: string;
}

/**
 * Resolves a generator input reference to a numeric value for the current tick.
 *
 * Dynamic/transformer generators call this instead of implementing their own
 * input resolution logic. Supports five resolution strategies:
 *
 * - **member**: Reads from `context.memberValues` — the member must be defined
 *   earlier in the model's members map so it's already evaluated this tick.
 * - **previous_member**: Reads from `context.previousProcessValues` — prior-tick
 *   process truth, seeded from the asset's last known values on first tick.
 * - **param**: Reads from `context.parameters` — a static value per asset.
 * - **port**: Reads from `context.inputPorts` — a cross-asset input port: the bound
 *   source member's value from the previous substep, or the port default.
 * - **generator**: Evaluates an inline sub-generator. The sub-generator asset
 *   must be created once at initialization (not every tick) and passed via `subGenerator`.
 *
 * @param input - The input reference from the generator's config.
 * @param context - Current tick's generator context.
 * @param subGenerator - Pre-created sub-generator asset (required if input uses inline generator).
 * @returns The resolved numeric value for this tick.
 * @throws GeneratorConfigError if the referenced member or parameter is missing.
 */
export function resolveInput(
  input: ResolvedGeneratorInput,
  context: GeneratorContext,
  subGenerator?: Generator,
  errorContext?: ResolveInputErrorContext,
): number {
  const memberName = errorContext?.memberName ?? "(unknown)";
  const modelName = errorContext?.modelName ?? "(unknown)";

  const value = resolveScalarInput(input, context, subGenerator, errorContext);
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  throw new GeneratorConfigError(
    memberName,
    modelName,
    `Generator input resolved to non-numeric value "${String(value)}".`,
    "Use a numeric input, or a Boolean input where 0/1 semantics are acceptable.",
  );
}

export function resolveScalarInput(
  input: ResolvedGeneratorInput,
  context: GeneratorContext,
  subGenerator?: Generator,
  errorContext?: ResolveInputErrorContext,
): number | string | boolean {
  const memberName = errorContext?.memberName ?? "(unknown)";
  const modelName = errorContext?.modelName ?? "(unknown)";

  if ("member" in input && input.member !== undefined) {
    const val = context.memberValues.get(input.member);
    if (val === undefined) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Input member "${input.member}" not found in memberValues.`,
        `Ensure member "${input.member}" is defined earlier in the model's members map so it is evaluated before this generator runs.`,
      );
    }
    return val;
  }

  if ("previous_member" in input && input.previous_member !== undefined) {
    const val = context.previousProcessValues.get(input.previous_member);
    if (val === undefined) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Previous input member "${input.previous_member}" not found in previousProcessValues.`,
        `Ensure member "${input.previous_member}" exists and has an initial/default value before using previous_member input.`,
      );
    }
    return val;
  }

  if ("param" in input && input.param !== undefined) {
    const val = context.parameters[input.param];
    if (val === undefined) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Input parameter "${input.param}" not found.`,
        `Ensure parameter "${input.param}" is defined in the model's parameters section.`,
      );
    }
    return val;
  }

  if ("port" in input && input.port !== undefined) {
    const val = context.inputPorts.get(input.port);
    if (val === undefined) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Input port "${input.port}" not found.`,
        `Declare "${input.port}" under the model's inputs section.`,
      );
    }
    return val;
  }

  if ("generator" in input && subGenerator) {
    return subGenerator.generate(context);
  }

  throw new GeneratorConfigError(
    memberName,
    modelName,
    "Generator input must specify member, previous_member, param, port, or generator.",
    'Use { member: "name" }, { previous_member: "name" }, { param: "name" }, { port: "name" }, or { generator: { type: ... } }.',
  );
}
