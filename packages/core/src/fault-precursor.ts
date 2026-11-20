import type { Fault } from "@miravo/shared";
import type { FaultState } from "./fault-engine.ts";

function precursorWeight(fault: Fault, memberName: string, state: FaultState | undefined): number {
  const precursor = fault.precursor;
  if (!precursor || !state || state.recovering) return 0;
  if (state.precursor) return Math.min(1, state.precursorElapsed / precursor.duration_s);
  const faultEffect = fault.effects[memberName];
  if (!faultEffect || typeof faultEffect === "string" || faultEffect.onset_s === undefined) {
    return 0;
  }
  return 1 - Math.min(1, state.elapsed / faultEffect.onset_s);
}

function applyPrecursorEffect(
  value: number,
  memberName: string,
  fault: Fault,
  state: FaultState | undefined,
): number {
  const effect = fault.precursor?.effects[memberName];
  if (!effect) return value;
  const weight = precursorWeight(fault, memberName, state);
  if (weight === 0) return value;
  let result = value;
  if (effect.multiplier !== undefined) result *= 1 + (effect.multiplier - 1) * weight;
  if (effect.offset !== undefined) result += effect.offset * weight;
  return result;
}

function createPrecursorState(): FaultState {
  return {
    remaining: 0,
    pendingSample: false,
    elapsed: 0,
    recovering: false,
    recoveryElapsed: 0,
    recoverySeconds: 0,
    precursor: true,
    precursorElapsed: 0,
  };
}

export { applyPrecursorEffect, createPrecursorState };
