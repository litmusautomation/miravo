import type { GeneratorContext, ObservationEffectConfig } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { createDeadbandEffect } from "./deadband.ts";
import { createDriftEffect } from "./drift.ts";
import { createGapEffect } from "./gap.ts";
import { createNoiseBurstEffect } from "./noise-burst.ts";
import { createOutlierEffect } from "./outlier.ts";
import { createQuantizeEffect } from "./quantize.ts";
import { createStuckEffect } from "./stuck.ts";
import { createWhiteNoiseEffect } from "./white-noise.ts";

/** Result of applying one or more observation effects to a process value. */
export interface ObservationResult {
  readonly value: number;
  readonly quality: "good" | "uncertain" | "bad";
  /** Frozen timestamp (e.g., during sensor gap). Undefined = use current simulation time. */
  readonly timestamp?: number | undefined;
}

/** A single observation effect that transforms a process value into an observed value. */
export interface ObservationEffect {
  readonly type: string;
  observe(value: number, context: GeneratorContext): ObservationResult;
}

/** Stateful observation effects can serialize/restore their internal state for persistence. */
export interface StatefulObservationEffect extends ObservationEffect {
  serialize(): Record<string, unknown>;
  restore(state: Record<string, unknown>): void;
}

function isStateful(effect: ObservationEffect): effect is StatefulObservationEffect {
  return "serialize" in effect && "restore" in effect;
}

type Quality = "good" | "uncertain" | "bad";
const QUALITY_ORDER: Record<Quality, number> = { good: 0, uncertain: 1, bad: 2 };
const QUALITY_BY_ORDER = ["good", "uncertain", "bad"] as const;

export function worstQuality(
  a: "good" | "uncertain" | "bad",
  b: "good" | "uncertain" | "bad",
): "good" | "uncertain" | "bad" {
  const aOrder = QUALITY_ORDER[a] ?? 0;
  const bOrder = QUALITY_ORDER[b] ?? 0;
  return QUALITY_BY_ORDER[Math.max(aOrder, bOrder)] ?? "good";
}

/**
 * A chain of observation effects applied sequentially to a member's process value.
 * Quality is the worst-of all effects. If any effect returns a `timestamp`, the chain keeps
 * the **last** non-undefined timestamp in declaration order (later effects overwrite earlier ones).
 */
export class ObservationChain {
  readonly #effects: readonly ObservationEffect[];

  constructor(effects: readonly ObservationEffect[]) {
    this.#effects = effects;
  }

  observe(processValue: number, context: GeneratorContext): ObservationResult {
    let value = processValue;
    let quality: "good" | "uncertain" | "bad" = "good";
    let timestamp: number | undefined;

    for (const effect of this.#effects) {
      const result = effect.observe(value, context);
      value = result.value;
      quality = worstQuality(quality, result.quality);
      if (result.timestamp !== undefined) {
        timestamp = result.timestamp;
      }
    }

    return { value, quality, timestamp };
  }

  /** Serialize all stateful effects for persistence. Keyed by effect index. */
  serialize(): Record<string, Record<string, unknown>> {
    const state: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < this.#effects.length; i++) {
      const effect = this.#effects[i];
      if (effect && isStateful(effect)) {
        state[String(i)] = effect.serialize();
      }
    }
    return state;
  }

  /** Restore stateful effect state from persisted data. */
  restore(state: Record<string, Record<string, unknown>>): void {
    for (let i = 0; i < this.#effects.length; i++) {
      const effect = this.#effects[i];
      const effectState = state[String(i)];
      if (effect && isStateful(effect) && effectState) {
        effect.restore(effectState);
      }
    }
  }
}

function resolveScale(
  effectConfig: ObservationEffectConfig,
  euRange: readonly [number, number] | undefined,
  memberName: string,
): number {
  if ("scale" in effectConfig && effectConfig.scale !== undefined) {
    return effectConfig.scale;
  }
  if (euRange) {
    return euRange[1] - euRange[0];
  }
  throw new MiravoError(
    `Observation effect "${effectConfig.type}" on member "${memberName}" has no scale.`,
    `Add eu_range: [min, max] to the member definition, or add scale: <number> to the effect.`,
  );
}

function createEffect(
  config: ObservationEffectConfig,
  euRange: readonly [number, number] | undefined,
  memberName: string,
): ObservationEffect {
  switch (config.type) {
    case "white_noise":
      return createWhiteNoiseEffect(config, resolveScale(config, euRange, memberName));
    case "drift":
      return createDriftEffect(config, resolveScale(config, euRange, memberName));
    case "outlier":
      return createOutlierEffect(config, resolveScale(config, euRange, memberName));
    case "gap":
      return createGapEffect(config);
    case "noise_burst":
      return createNoiseBurstEffect(config, resolveScale(config, euRange, memberName));
    case "quantize":
      return createQuantizeEffect(config, euRange);
    case "deadband": {
      const band =
        config.absolute ??
        (euRange && config.percent !== undefined
          ? ((euRange[1] - euRange[0]) * config.percent) / 100
          : undefined);
      if (band === undefined) {
        throw new MiravoError(
          `Observation effect "deadband" on member "${memberName}" has no band.`,
          "Set deadband.absolute, or deadband.percent with an eu_range on the member.",
        );
      }
      return createDeadbandEffect(band);
    }
    case "stuck":
      return createStuckEffect(config);
    default: {
      const _exhaustive: never = config;
      throw new MiravoError(
        `Unknown observation effect type: "${(_exhaustive as ObservationEffectConfig).type}".`,
        "Valid types are: white_noise, drift, outlier, gap, noise_burst, quantize, deadband, stuck.",
      );
    }
  }
}

/**
 * Create an observation chain from an array of effect configs.
 * Scale is resolved once at creation time (not per tick).
 */
export function createObservationChain(
  configs: readonly ObservationEffectConfig[],
  euRange: readonly [number, number] | undefined,
  memberName: string,
): ObservationChain {
  const effects = configs.map((config) => createEffect(config, euRange, memberName));
  return new ObservationChain(effects);
}
