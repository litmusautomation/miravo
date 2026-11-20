import type { Generator, GeneratorContext, RampGenerator } from "@miravo/shared";
import { clampValue } from "./generator-utils.ts";

function createRampGenerator(config: RampGenerator): Generator {
  return {
    type: "ramp",
    generate(context: GeneratorContext): number {
      const t = context.simulationTime;
      let value: number;

      if (t < config.start_time) {
        value = config.start_value;
      } else if (t < config.start_time + config.duration) {
        value = config.start_value + config.rate * (t - config.start_time);
      } else {
        value = config.start_value + config.rate * config.duration;
      }

      return clampValue(value, config.min, config.max);
    },
  };
}

export { createRampGenerator };
