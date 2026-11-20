import type { GateGenerator, Generator, GeneratorContext } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createGenerator } from "./index.ts";
import { resolveScalarInput } from "./resolve-input.ts";

function createGateGenerator(config: GateGenerator, modelName = "", memberName = ""): Generator {
  const subGen =
    "generator" in config.input && config.input.generator
      ? createGenerator(config.input.generator, modelName, memberName)
      : undefined;

  return {
    type: "gate",
    generate(context: GeneratorContext) {
      const enabled = context.memberValues.get(config.enabled_member);
      if (enabled === undefined) {
        throw new GeneratorConfigError(
          memberName,
          modelName,
          `Gate enabled_member "${config.enabled_member}" is not available in memberValues.`,
          `Define "${config.enabled_member}" earlier in the model so it is evaluated before "${memberName}".`,
        );
      }
      if (typeof enabled !== "boolean") {
        throw new GeneratorConfigError(
          memberName,
          modelName,
          `Gate enabled_member "${config.enabled_member}" resolved to "${String(enabled)}" instead of Boolean.`,
          `Use a Boolean member for "${config.enabled_member}".`,
        );
      }

      if (!enabled) {
        return config.disabled_value;
      }

      return resolveScalarInput(config.input, context, subGen, { modelName, memberName });
    },
  };
}

export { createGateGenerator };
