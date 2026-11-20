import type { Generator, GeneratorContext, WaveformGenerator } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

function createWaveformGenerator(config: WaveformGenerator, modelName: string): Generator {
  return {
    type: "waveform",
    generate(context: GeneratorContext): number {
      const center = resolveParamRef(config.center, context.parameters, modelName);
      const phase =
        (((context.simulationTime % config.period) + config.period) % config.period) /
        config.period;

      switch (config.shape) {
        case "sawtooth":
          return center + config.amplitude * (2 * phase - 1);
        case "triangle":
          return center + config.amplitude * (1 - 4 * Math.abs(phase - 0.5));
        case "square":
          return center + config.amplitude * (phase < config.duty_cycle ? 1 : -1);
        case "pulse":
          return center + (phase < config.duty_cycle ? config.amplitude : 0);
        default: {
          const _: never = config.shape;
          void _;
          return center;
        }
      }
    },
  };
}

export { createWaveformGenerator };
