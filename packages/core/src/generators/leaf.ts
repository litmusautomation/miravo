import type { Generator, LeafGeneratorConfig } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { createChirpGenerator } from "./chirp.ts";
import { createCorrelatedGenerator } from "./correlated.ts";
import { createImpulseGenerator } from "./impulse.ts";
import { createMeanRevertingNoiseGenerator } from "./mean-reverting-noise.ts";
import { createNoiseGenerator } from "./noise.ts";
import { createRampGenerator } from "./ramp.ts";
import { createRandomWalkGenerator } from "./random-walk.ts";
import { createSineGenerator } from "./sine.ts";
import { createStateMachineGenerator } from "./state-machine.ts";
import { createStepGenerator } from "./step.ts";
import { createTimetableGenerator } from "./timetable.ts";
import { createWaveformGenerator } from "./waveform.ts";

/**
 * Create a leaf generator (any type except health-dependent and dynamic/transformer)
 * from a validated config. Uses an exhaustive switch with a never check to ensure
 * all types are handled.
 */
function createLeafGenerator(
  config: LeafGeneratorConfig,
  modelName: string,
  memberName: string,
): Generator {
  switch (config.type) {
    case "sine":
      return createSineGenerator(config, modelName);
    case "random-walk":
      return createRandomWalkGenerator(config, modelName, memberName);
    case "noise":
      return createNoiseGenerator(config, modelName);
    case "step":
      return createStepGenerator(config);
    case "correlated":
      return createCorrelatedGenerator(config, modelName, memberName);
    case "state-machine":
      return createStateMachineGenerator(config, modelName, memberName);
    case "ramp":
      return createRampGenerator(config);
    case "mean-reverting-noise":
      return createMeanRevertingNoiseGenerator(config, modelName);
    case "timetable":
      return createTimetableGenerator(config, modelName, memberName);
    case "waveform":
      return createWaveformGenerator(config, modelName);
    case "chirp":
      return createChirpGenerator(config, modelName);
    case "impulse":
      return createImpulseGenerator(config);
    default: {
      const _exhaustive: never = config;
      throw new MiravoError(
        `Unknown leaf generator type: "${(_exhaustive as LeafGeneratorConfig).type}".`,
        "Valid leaf generator types are: sine, random-walk, noise, step, correlated, state-machine, ramp, mean-reverting-noise, timetable, waveform, chirp, impulse.",
      );
    }
  }
}

export { createLeafGenerator };
