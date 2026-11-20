import type { ChirpGenerator, Generator, GeneratorContext } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

/**
 * Chirp (frequency sweep) generator.
 *
 * Produces a sinusoidal tag whose instantaneous frequency sweeps from
 * `start_freq_hz` to `end_freq_hz` over `sweep_duration` seconds. The phase
 * is accumulated tick-by-tick to avoid discontinuities at sweep boundaries.
 *
 * Sweep modes:
 * - "linear": frequency ramps linearly (constant df/dt)
 * - "exponential": frequency grows/declines exponentially (constant df/f — musical sweep)
 *
 * Repeat behavior:
 * - `repeat: true` (default): the sweep loops continuously with period = sweep_duration.
 *   Phase is NOT reset between cycles, so the waveform is continuous.
 * - `repeat: false`: the sweep runs once. After sweep_duration, time is clamped and
 *   the chirp holds at `end_freq_hz` — the tag continues oscillating at the final
 *   frequency indefinitely (it never stops).
 *
 * Frequencies are validated at runtime against the tick interval by the scheduler.
 */
function createChirpGenerator(config: ChirpGenerator, modelName: string): Generator {
  let phase = 0;

  return {
    type: "chirp",
    generate(context: GeneratorContext): number {
      const center = resolveParamRef(config.center, context.parameters, modelName);
      const dt = context.dt;

      let t = context.simulationTime;
      if (config.repeat) {
        t = ((t % config.sweep_duration) + config.sweep_duration) % config.sweep_duration;
      } else {
        t = Math.min(t, config.sweep_duration);
      }

      let freq: number;
      if (config.sweep === "exponential" && config.start_freq_hz > 0) {
        const ratio = config.end_freq_hz / config.start_freq_hz;
        freq = config.start_freq_hz * ratio ** (t / config.sweep_duration);
      } else {
        freq =
          config.start_freq_hz +
          ((config.end_freq_hz - config.start_freq_hz) * t) / config.sweep_duration;
      }

      phase += 2 * Math.PI * freq * dt;

      return center + config.amplitude * Math.sin(phase);
    },
  };
}

export { createChirpGenerator };
