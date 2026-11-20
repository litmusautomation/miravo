import type { GeneratorContext } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { ObservationEffect, ObservationResult } from "./index.ts";

function tidy(value: number): number {
  return Number(value.toPrecision(12));
}

/**
 * ADC / display quantization: snaps the value to a fixed grid.
 * - `resolution`: grid anchored at 0 (round(v / res) * res).
 * - `bits`: step = span / (2^bits - 1), grid anchored at eu_range min.
 * Stateless. Declared after additive effects so noise is quantized, not added after.
 */
export function createQuantizeEffect(
  config: { readonly resolution?: number | undefined; readonly bits?: number | undefined },
  euRange: readonly [number, number] | undefined,
): ObservationEffect {
  const step =
    config.resolution ??
    (euRange && config.bits !== undefined
      ? (euRange[1] - euRange[0]) / (2 ** config.bits - 1)
      : undefined);
  if (step === undefined || !(step > 0)) {
    throw new MiravoError(
      'Observation effect "quantize" has no valid step.',
      "Set quantize.resolution, or quantize.bits with an eu_range on the member.",
    );
  }
  const origin = config.resolution === undefined && euRange ? euRange[0] : 0;

  return {
    type: "quantize",
    observe(value: number, _context: GeneratorContext): ObservationResult {
      return { value: tidy(origin + Math.round((value - origin) / step) * step), quality: "good" };
    },
  };
}
