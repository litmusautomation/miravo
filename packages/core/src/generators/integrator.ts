/**
 * Integrator / Totalizer Generator — Accumulates integral of a rate tag.
 *
 * Performs discrete-time integration: each tick adds dt * (gain * input + bias_rate)
 * to the accumulated value. This converts a rate tag into a cumulative quantity.
 *
 * Use cases:
 * - Tank level from flow rate: level = integral of net flow (inflow - outflow)
 * - Energy metering: kWh = integral of kW over time
 * - Runtime hours: hours = integral of "is_running" (1 or 0) * dt / 3600
 * - Production counters: total parts = integral of parts/second
 * - Odometer/trip meter: distance = integral of speed
 *
 * Features:
 * - Clamping to [min, max] prevents overflow (tank can't go below 0% or above 100%)
 * - Wrap mode: when value exceeds wrap_at, it wraps to 0 (odometer behavior: 9999 → 0)
 * - bias_rate: constant rate offset applied every tick (models constant drain/gain)
 * - gain: unit conversion factor (e.g., 1/3600 to convert seconds to hours)
 *
 * Formula:
 *   value = prev + dt * (gain * input(t) + bias_rate)
 *   value = clamp(value, min, max)
 *   if wrap: value = value % wrap_at
 */
import type { Generator, GeneratorContext, IntegratorGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createTickTracker, maybeCreateSubGenerator } from "./generator-utils.ts";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";
import { resolveInput } from "./resolve-input.ts";

function createIntegratorGenerator(
  config: IntegratorGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let prev: number | undefined;
  const ticker = createTickTracker();
  const subGen = maybeCreateSubGenerator(config.input, modelName, memberName, createGenerator);

  if (
    config.wrap &&
    (config.wrap_at === null || !Number.isFinite(config.wrap_at) || config.wrap_at <= 0)
  ) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      `Invalid wrap_at (${String(config.wrap_at)}) for integrator wrap mode.`,
      "Set wrap_at to a finite number greater than 0 when wrap is true.",
    );
  }

  return {
    type: "integrator",
    generate(context: GeneratorContext): number {
      prev ??= resolveParamRef(config.initial_value, context.parameters, modelName);
      const dt = ticker.tick(context);
      if (dt <= 0) return prev;

      const inputVal = resolveInput(config.input, context, subGen, { modelName, memberName });
      const gain = resolveParamRef(config.gain, context.parameters, modelName);
      let value = prev + dt * (gain * inputVal + config.bias_rate);

      if (config.wrap && config.wrap_at !== null && value >= config.wrap_at) {
        value = value % config.wrap_at;
      }

      value = Math.max(config.min, Math.min(config.max, value));

      prev = value;
      return value;
    },
  };
}

export { createIntegratorGenerator };
