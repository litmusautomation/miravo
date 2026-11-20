/**
 * Hysteresis Relay Generator — Two-threshold ON/OFF switching.
 *
 * Implements a relay with hysteresis (dead band) between two thresholds. Once
 * the output switches ON, it stays ON until the input crosses the opposite
 * threshold. The gap between thresholds prevents chattering that would occur
 * with a single-threshold comparator.
 *
 * Use cases:
 * - Thermostat control: heater ON below 18C, OFF above 22C
 * - Level switch: pump ON when tank > 80%, OFF when tank < 60%
 * - Pressure switch: relief valve opens above 10 bar, closes below 8 bar
 * - Any threshold-driven ON/OFF control with a dead band
 *
 * Modes:
 * - "rising" (default): ON when input rises above on_threshold, OFF when it falls below off_threshold.
 *   Constraint: off_threshold < on_threshold (e.g., cooling: ON at 80C, OFF at 60C).
 *
 * - "falling": ON when input falls below on_threshold, OFF when it rises above off_threshold.
 *   Constraint: on_threshold < off_threshold (e.g., heating: ON at 18C, OFF at 22C).
 *
 * output_on / output_off can be numbers or strings (e.g., "heating" / "idle") for
 * enum-type members.
 *
 * Formula (rising mode):
 *   if state == OFF and input >= on_threshold → state = ON
 *   if state == ON and input <= off_threshold → state = OFF
 *
 * Formula (falling mode):
 *   if state == OFF and input <= on_threshold → state = ON
 *   if state == ON and input >= off_threshold → state = OFF
 */
import type { Generator, GeneratorContext, HysteresisRelayGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";
import { resolveInput } from "./resolve-input.ts";

function validateThresholdOrder(
  mode: HysteresisRelayGenerator["mode"],
  onThreshold: number,
  offThreshold: number,
  modelName: string,
  memberName: string,
): void {
  if (mode === "rising" && offThreshold >= onThreshold) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      `In rising mode, off_threshold (${offThreshold}) must be less than on_threshold (${onThreshold}).`,
      "Set off_threshold < on_threshold for rising mode, or use mode: falling for inverted logic.",
    );
  }
  if (mode === "falling" && onThreshold >= offThreshold) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      `In falling mode, on_threshold (${onThreshold}) must be less than off_threshold (${offThreshold}).`,
      "Set on_threshold < off_threshold for falling mode, or use mode: rising for standard logic.",
    );
  }
}

function createHysteresisRelayGenerator(
  config: HysteresisRelayGenerator,
  modelName: string,
  memberName: string,
): Generator {
  const hasDynamicThresholds =
    typeof config.on_threshold === "string" || typeof config.off_threshold === "string";

  if (!hasDynamicThresholds) {
    const { on_threshold: onThreshold, off_threshold: offThreshold } = config;
    if (typeof onThreshold === "number" && typeof offThreshold === "number") {
      validateThresholdOrder(config.mode, onThreshold, offThreshold, modelName, memberName);
    }
  }

  let state: "on" | "off" = config.initial_state;

  const subGen =
    "generator" in config.input
      ? createGenerator(config.input.generator, modelName, memberName)
      : undefined;

  return {
    type: "hysteresis-relay",
    generate(context: GeneratorContext): number | string {
      const inputVal = resolveInput(config.input, context, subGen, { modelName, memberName });
      const onThreshold = resolveParamRef(config.on_threshold, context.parameters, modelName);
      const offThreshold = resolveParamRef(config.off_threshold, context.parameters, modelName);
      if (hasDynamicThresholds) {
        validateThresholdOrder(config.mode, onThreshold, offThreshold, modelName, memberName);
      }

      if (config.mode === "rising") {
        if (state === "off" && inputVal >= onThreshold) state = "on";
        else if (state === "on" && inputVal <= offThreshold) state = "off";
      } else {
        if (state === "off" && inputVal <= onThreshold) state = "on";
        else if (state === "on" && inputVal >= offThreshold) state = "off";
      }

      return state === "on" ? config.output_on : config.output_off;
    },
  };
}

export { createHysteresisRelayGenerator };
