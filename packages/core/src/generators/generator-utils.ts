import type { Generator, GeneratorContext } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";
import type { ResolvedGeneratorInput } from "./resolve-input.ts";
import { resolveInput } from "./resolve-input.ts";

/**
 * Clamp a value to an optional [min, max] range.
 *
 * A `null` bound means "no limit on that side".  This matches the
 * convention used by every generator schema that exposes optional
 * min/max fields.
 */
export function clampValue(value: number, min: number | null, max: number | null): number {
  if (min !== null && value < min) return min;
  if (max !== null && value > max) return max;
  return value;
}

function calcDeltaTime(simulationTime: number, lastTime: number | undefined): number {
  return lastTime !== undefined ? simulationTime - lastTime : 0;
}

/**
 * Encapsulates the stateful dt/lastTime tracking shared by all time-dependent
 * generators. Call `tick()` each generate cycle — it returns the dt and updates
 * internal time state.
 */
export function createTickTracker(): {
  /** Returns dt (0 on first call). Updates internal time state. */
  tick: (context: GeneratorContext) => number;
  /** True only before the first tick() call. */
  isFirstCall: boolean;
} {
  let lastTime: number | undefined;
  const tracker = {
    isFirstCall: true,
    tick(context: GeneratorContext): number {
      const dt = calcDeltaTime(context.simulationTime, lastTime);
      lastTime = context.simulationTime;
      tracker.isFirstCall = false;
      return dt;
    },
  };
  return tracker;
}

/**
 * Create a sub-generator from an input config if it uses an inline generator.
 * Returns `undefined` when the input references a member or parameter instead.
 */
export function maybeCreateSubGenerator(
  input: { generator?: unknown } | Record<string, unknown>,
  modelName: string,
  memberName: string,
  createGeneratorFn: (config: never, modelName: string, memberName: string) => Generator,
): Generator | undefined {
  if ("generator" in input && input.generator !== undefined) {
    return createGeneratorFn(input.generator as never, modelName, memberName);
  }
  return undefined;
}

/**
 * Resolve gain/bias param refs and compute `gain * inputVal + bias`.
 * Shared by first-order-lag and second-order generators.
 */
export function resolveInputTarget(
  inputVal: number,
  gain: number | string,
  bias: number | string,
  parameters: Readonly<Record<string, number>>,
  modelName: string,
): number {
  const g = resolveParamRef(gain, parameters, modelName);
  const b = resolveParamRef(bias, parameters, modelName);
  return g * inputVal + b;
}

/**
 * Advance the tick tracker and resolve the input value in one step.
 * Returns `null` when `dt <= 0` (first tick or no time elapsed), signaling
 * the caller to return its previous value unchanged.
 */
export function tickAndResolveInput(
  ticker: ReturnType<typeof createTickTracker>,
  context: GeneratorContext,
  input: ResolvedGeneratorInput,
  subGen: Generator | undefined,
  modelName: string,
  memberName: string,
): { dt: number; inputVal: number } | null {
  const dt = ticker.tick(context);
  if (dt <= 0) return null;
  const inputVal = resolveInput(input, context, subGen, { modelName, memberName });
  return { dt, inputVal };
}
