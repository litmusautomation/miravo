import type { Generator, GeneratorContext, StateMachineGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";

function createStateMachineGenerator(
  config: StateMachineGenerator,
  modelName: string,
  memberName: string,
): Generator {
  if (!config.states.includes(config.initial)) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      `State machine initial state "${config.initial}" is not in states: [${config.states.join(", ")}].`,
      `Set initial to one of: ${config.states.join(", ")}.`,
    );
  }

  for (const transition of config.transitions) {
    if (!config.states.includes(transition.from)) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Transition from "${transition.from}" references non-existent state.`,
        `Valid states are: ${config.states.join(", ")}.`,
      );
    }
    if (!config.states.includes(transition.to)) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Transition to "${transition.to}" references non-existent state.`,
        `Valid states are: ${config.states.join(", ")}.`,
      );
    }
  }
  let currentState = config.initial;

  return {
    type: "state-machine",
    generate(context: GeneratorContext): string {
      for (const transition of config.transitions) {
        if (transition.from !== currentState) continue;

        if (transition.on === "fault" && context.activeFaults.size === 0) continue;

        const probability =
          transition.rate_per_hour === undefined
            ? 1
            : -Math.expm1((-transition.rate_per_hour * context.dt) / 3600);
        if (context.rng.next() < probability) {
          currentState = transition.to;
          break;
        }
      }

      return currentState;
    },
  };
}

export { createStateMachineGenerator };
