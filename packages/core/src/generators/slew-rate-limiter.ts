/**
 * Slew Rate Limiter Generator — Bounds the rate of change of a tag.
 *
 * Output tracks the input tag but can't change faster than the configured
 * rising/falling rates (units/second). If the input changes slowly, the output
 * follows exactly with no distortion. If the input changes abruptly, the output
 * ramps at the maximum allowed rate.
 *
 * Use cases:
 * - VFD acceleration/deceleration limits: RPM feedback can't change faster than mechanical limits
 * - Valve actuator travel speed: valve position follows setpoint but limited by motor speed
 * - Control tag rate limiting: prevents actuator damage from sudden setpoint changes
 * - Temperature rate limiting: oven temperature can only rise/fall at physical limits
 *
 * Asymmetric rates are common in practice:
 * - VFDs often accelerate slower than they decelerate
 * - Heating is often slower than cooling (or vice versa)
 * - Filling is often faster than draining
 *
 * Formula:
 *   delta = input(t) - prev
 *   max_rise = rate_up * dt
 *   max_fall = rate_down * dt
 *   clamped_delta = clamp(delta, -max_fall, +max_rise)
 *   value = prev + clamped_delta
 *
 * If rate_down is not specified, it defaults to rate_up (symmetric limiting).
 * Very large rates effectively make this a pass-through.
 */
import type { Generator, GeneratorContext, SlewRateLimiterGenerator } from "@miravo/shared";
import {
  clampValue,
  createTickTracker,
  maybeCreateSubGenerator,
  tickAndResolveInput,
} from "./generator-utils.ts";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";

function createSlewRateLimiterGenerator(
  config: SlewRateLimiterGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let prev: number | undefined;
  const ticker = createTickTracker();
  const rateDown = config.rate_down ?? config.rate_up;
  const subGen = maybeCreateSubGenerator(config.input, modelName, memberName, createGenerator);

  return {
    type: "slew-rate-limiter",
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

      const delta = tick.inputVal - prev;
      const { dt } = tick;
      const maxRise = config.rate_up * dt;
      const maxFall = rateDown * dt;
      const clampedDelta = Math.max(-maxFall, Math.min(maxRise, delta));
      let value = prev + clampedDelta;

      value = clampValue(value, config.min, config.max);

      prev = value;
      return value;
    },
  };
}

export { createSlewRateLimiterGenerator };
