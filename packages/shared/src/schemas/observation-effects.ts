import { z } from "zod";

/** Gaussian white noise: value + N(0, strength × scale). */
export const WhiteNoiseEffectSchema = z
  .object({
    type: z.literal("white_noise"),
    /** Noise strength as fraction of scale (0–1). */
    strength: z.number().min(0).max(1),
    /** Absolute scale override (engineering units). If omitted, uses member eu_range span. */
    scale: z.number().positive().optional(),
  })
  .strict();

/**
 * AR(1) / Ornstein-Uhlenbeck additive drift. Wanders over timescale τ seconds
 * with variance bounded at σ². At slow tick rates, this replaces "pink noise"
 * which would be mislabeled low-frequency drift.
 */
export const DriftEffectSchema = z
  .object({
    type: z.literal("drift"),
    /** Time constant in seconds — controls how fast the drift decorrelates. */
    tau: z.number().positive(),
    /** Drift magnitude as fraction of scale (0–1). Bounds the steady-state variance. */
    sigma: z.number().min(0).max(1),
    /** Absolute scale override (engineering units). If omitted, uses member eu_range span. */
    scale: z.number().positive().optional(),
  })
  .strict();

/** Random outlier injection: per-tick chance to add an extreme offset (value ± magnitude × scale). */
export const OutlierEffectSchema = z
  .object({
    type: z.literal("outlier"),
    /** Probability of an outlier per tick (0–1). */
    probability: z.number().min(0).max(1),
    /** Outlier magnitude as multiplier of scale. Value becomes value ± magnitude × scale. */
    magnitude: z.number().positive(),
    /** Absolute scale override (engineering units). If omitted, uses member eu_range span. */
    scale: z.number().positive().optional(),
  })
  .strict();

/**
 * Data dropout / sensor gap: hold last good value for N ticks with bad quality.
 * Timestamp is frozen during the gap so consumers can detect staleness.
 */
export const GapEffectSchema = z
  .object({
    type: z.literal("gap"),
    /** Probability of a gap starting per tick (0–1). */
    probability: z.number().min(0).max(1),
    /** Duration of the gap in ticks. */
    duration: z.number().int().positive().default(10),
  })
  .strict();

/**
 * Burst noise: probabilistic activation of high-amplitude Gaussian for N ticks.
 * Models intermittent interference (welding, motor starts, relay switching).
 */
export const NoiseBurstEffectSchema = z
  .object({
    type: z.literal("noise_burst"),
    /** Probability of a burst starting per tick (0–1). */
    probability: z.number().min(0).max(1),
    /** Duration of the burst in ticks. */
    duration: z.number().int().positive().default(5),
    /** Burst noise strength as fraction of scale (0–1). */
    strength: z.number().min(0).max(1),
    /** Absolute scale override (engineering units). If omitted, uses member eu_range span. */
    scale: z.number().positive().optional(),
  })
  .strict();

/**
 * ADC / display quantization: snaps the observed value to a fixed grid.
 * Exactly one of `resolution` (engineering units) or `bits` (ADC resolution over eu_range).
 * With `bits`, step = eu_range span / (2^bits − 1) and the grid starts at eu_range min.
 * Must be declared after all additive effects (white_noise, drift, outlier, noise_burst).
 */
const QuantizeEffectSchema = z
  .object({
    type: z.literal("quantize"),
    /** Grid step in engineering units. */
    resolution: z.number().positive().optional(),
    /** ADC bit depth (8–24). Requires eu_range on the member. */
    bits: z.number().int().min(8).max(24).optional(),
  })
  .strict();

/**
 * Report-by-exception deadband: holds the last reported value until the process value
 * moves further than the band, then reports the new value. Exactly one of `absolute`
 * (engineering units) or `percent` (of eu_range span, 0–100).
 */
const DeadbandEffectSchema = z
  .object({
    type: z.literal("deadband"),
    absolute: z.number().positive().optional(),
    percent: z.number().positive().max(100).optional(),
  })
  .strict();

/**
 * Stuck transmitter: freezes the reported value for a duration while the timestamp keeps
 * advancing. Default quality "good" (silent failure: consumers see a flat line).
 */
const StuckEffectSchema = z
  .object({
    type: z.literal("stuck"),
    /** Probability of a freeze starting per tick (0–1). */
    probability: z.number().min(0).max(1),
    /** Freeze duration in simulated seconds: a number, or [min, max] sampled uniformly. */
    duration_s: z.union([
      z.number().positive(),
      z.tuple([z.number().positive(), z.number().positive()]),
    ]),
    quality: z.enum(["good", "uncertain"]).default("good"),
  })
  .strict();

/** Discriminated union of all observation effect types. */
export const ObservationEffectSchema = z.discriminatedUnion("type", [
  WhiteNoiseEffectSchema,
  DriftEffectSchema,
  OutlierEffectSchema,
  GapEffectSchema,
  NoiseBurstEffectSchema,
  QuantizeEffectSchema,
  DeadbandEffectSchema,
  StuckEffectSchema,
]);

/** Optional array of observation effects applied sequentially to a member's process value. */
export const ObservationEffectsArraySchema = z.array(ObservationEffectSchema).min(1).optional();

const EFFECT_STAGE: Readonly<Record<string, number>> = {
  white_noise: 0,
  drift: 0,
  outlier: 0,
  noise_burst: 0,
  quantize: 1,
  deadband: 2,
  stuck: 2,
};

interface ObservationEffectIssue {
  readonly index: number;
  readonly message: string;
}

/**
 * Cross-field checks Zod object shapes cannot express: exactly-one params, eu_range
 * requirements, duration ordering, and declaration order (quantize after additive effects,
 * deadband/stuck after quantize). Returns actionable messages.
 */
export function observationEffectIssues(
  effects: readonly z.infer<typeof ObservationEffectSchema>[],
  euRange: readonly [number, number] | undefined,
  memberName: string,
): ObservationEffectIssue[] {
  const issues: ObservationEffectIssue[] = [];
  let maxStage = 0;
  let maxStageType = "";
  effects.forEach((effect, index) => {
    const add = (message: string): void => {
      issues.push({ index, message });
    };
    if (effect.type === "quantize") {
      if ((effect.resolution === undefined) === (effect.bits === undefined)) {
        add(
          `Member "${memberName}" quantize needs exactly one of resolution or bits. Fix: use "quantize: { resolution: 0.1 }" or "quantize: { bits: 12 }".`,
        );
      }
      if (effect.bits !== undefined && !euRange) {
        add(
          `Member "${memberName}" quantize uses bits but has no eu_range. Fix: add eu_range: [min, max] to the member, or use resolution: <number>.`,
        );
      }
    } else if (effect.type === "deadband") {
      if ((effect.absolute === undefined) === (effect.percent === undefined)) {
        add(
          `Member "${memberName}" deadband needs exactly one of absolute or percent. Fix: use "deadband: { absolute: 0.5 }" or "deadband: { percent: 1 }".`,
        );
      }
      if (effect.percent !== undefined && !euRange) {
        add(
          `Member "${memberName}" deadband uses percent but has no eu_range. Fix: add eu_range: [min, max] to the member, or use absolute: <number>.`,
        );
      }
    } else if (
      effect.type === "stuck" &&
      Array.isArray(effect.duration_s) &&
      effect.duration_s[0] > effect.duration_s[1]
    ) {
      add(
        `Member "${memberName}" stuck duration_s [${effect.duration_s[0]}, ${effect.duration_s[1]}] has min > max. Fix: swap the values.`,
      );
    }

    const stage = EFFECT_STAGE[effect.type];
    if (stage === undefined) return;
    if (stage < maxStage) {
      add(
        `Member "${memberName}" declares "${effect.type}" after "${maxStageType}". Fix: order effects as white_noise/drift/outlier/noise_burst, then quantize, then deadband/stuck.`,
      );
    } else if (stage > maxStage) {
      maxStage = stage;
      maxStageType = effect.type;
    }
  });
  return issues;
}
