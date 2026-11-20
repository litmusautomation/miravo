/**
 * First-Order Lag Generator — PT1 / single-pole low-pass response.
 *
 * Tracks an input tag with exponential approach. The output smoothly
 * converges toward the input with a tunable time constant tau (seconds).
 * This is the most common dynamic behavior in industrial process systems:
 * temperature responses, pressure equalization, flow stabilization.
 *
 * Use cases:
 * - Thermal lag: boiler outlet temperature responding to burner firing rate
 * - Pressure equalization: vessel pressure following a valve change
 * - Tag filtering: smoothing a noisy tag with a known response time
 * - Motor speed: RPM following a VFD setpoint with mechanical inertia
 *
 * Formula (exact discrete update, unconditionally stable for any dt > 0):
 *   alpha = 1 - exp(-dt / tau)
 *   value = prev + alpha * (gain * input(t) + bias - prev)
 *
 * Why 1 - exp(-dt/tau) instead of dt/tau:
 * The naive Euler approximation alpha = dt/tau is unstable when dt > tau
 * (overshoots and oscillates). The exact formula is unconditionally stable
 * for any tick interval, making it safe even with variable or large time steps.
 *
 * Larger tau = slower response (takes ~3*tau seconds to reach 95% of a step change).
 * gain and bias transform the input before the lag: effective_input = gain * input + bias.
 */
import type { FirstOrderLagGenerator, Generator, GeneratorContext } from "@miravo/shared";
import {
  clampValue,
  createTickTracker,
  maybeCreateSubGenerator,
  resolveInputTarget,
  tickAndResolveInput,
} from "./generator-utils.ts";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";

function createFirstOrderLagGenerator(
  config: FirstOrderLagGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let prev: number | undefined;
  const ticker = createTickTracker();
  const subGen = maybeCreateSubGenerator(config.input, modelName, memberName, createGenerator);

  return {
    type: "first-order-lag",
    generate(context: GeneratorContext): number {
      prev ??= resolveParamRef(config.initial_value, context.parameters, modelName);
      const tick = tickAndResolveInput(
        ticker,
        context,
        config.input,
        subGen,
        modelName,
        memberName,
      );
      if (!tick) return prev;

      const target = resolveInputTarget(
        tick.inputVal,
        config.gain,
        config.bias,
        context.parameters,
        modelName,
      );
      const { dt } = tick;
      const alpha = Math.min(1, 1 - Math.exp(-dt / config.tau));
      let value = prev + alpha * (target - prev);

      value = clampValue(value, config.min, config.max);

      prev = value;
      return value;
    },
  };
}

export { createFirstOrderLagGenerator };
