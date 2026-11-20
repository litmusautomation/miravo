/**
 * Second-Order Underdamped/Overdamped Generator — Spring-mass-damper response.
 *
 * Tracks an input tag with the response of a second-order dynamic system.
 * For underdamped systems (damping_ratio < 1), the output overshoots and oscillates
 * before settling. For critically damped (= 1) or overdamped (> 1) systems, the
 * output approaches the target smoothly without overshoot.
 *
 * Use cases:
 * - Reactor temperature overshoot after setpoint change (PID tuning + thermal inertia)
 * - Servo positioning: motor overshoots target position before settling
 * - Pressure control: vessel pressure rings after disturbance
 * - Mechanical vibration: natural oscillation of a spring-loaded mechanism
 * - Control loops: any system with inertia and restoring force
 *
 * The response character is controlled by two parameters:
 * - natural_freq_hz: How fast the system responds (higher = faster oscillation)
 * - damping_ratio (zeta): How quickly oscillations decay
 *   - 0 < zeta < 1: Underdamped — overshoots and rings
 *   - zeta = 1: Critically damped — fastest approach without overshoot
 *   - zeta > 1: Overdamped — sluggish approach, no overshoot
 *
 * Formula (semi-implicit Euler state-space):
 *   omega_n = 2 * pi * natural_freq_hz
 *   error = effective_input - y
 *   acceleration = omega_n^2 * error - 2 * zeta * omega_n * v
 *   v += acceleration * dt
 *   y += v * dt
 *
 * Semi-implicit Euler (updating v before y) is more stable than explicit Euler
 * but not unconditionally stable. A warning condition exists for omega_n * dt > 1.
 */
import type { Generator, GeneratorContext, SecondOrderGenerator } from "@miravo/shared";
import {
  createTickTracker,
  maybeCreateSubGenerator,
  resolveInputTarget,
} from "./generator-utils.ts";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";
import { resolveInput } from "./resolve-input.ts";

function createSecondOrderGenerator(
  config: SecondOrderGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let y: number | undefined;
  let v = config.initial_velocity;
  const ticker = createTickTracker();

  const omegaN = 2 * Math.PI * config.natural_freq_hz;
  const subGen = maybeCreateSubGenerator(config.input, modelName, memberName, createGenerator);

  return {
    type: "second-order",
    generate(context: GeneratorContext): number {
      y ??= resolveParamRef(config.initial_value, context.parameters, modelName);
      const dt = ticker.tick(context);
      if (dt <= 0) return y;

      const inputVal = resolveInput(config.input, context, subGen, { modelName, memberName });
      const target = resolveInputTarget(
        inputVal,
        config.gain,
        config.bias,
        context.parameters,
        modelName,
      );

      const error = target - y;
      const acceleration = omegaN * omegaN * error - 2 * config.damping_ratio * omegaN * v;

      v += acceleration * dt;
      y += v * dt;

      const min =
        config.min === null ? null : resolveParamRef(config.min, context.parameters, modelName);
      const max =
        config.max === null ? null : resolveParamRef(config.max, context.parameters, modelName);
      if (min !== null && y < min) {
        y = min;
        v = 0;
      }
      if (max !== null && y > max) {
        y = max;
        v = 0;
      }

      return y;
    },
  };
}

export { createSecondOrderGenerator };
