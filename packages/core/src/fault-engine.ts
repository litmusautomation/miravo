import type { Fault, MemberScalar, MemberValue, SeededRNG } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import type { EventBus } from "./event-bus.ts";
import {
  evaluateConditionFromProcessValues,
  type ParsedCondition,
  parseCondition,
} from "./fault-condition.ts";
import { applyPrecursorEffect, createPrecursorState } from "./fault-precursor.ts";
import type { CompiledModel } from "./model-compiler.ts";
import { worstQuality } from "./observation/index.ts";

function getMaxEffectField(fault: Fault, field: "duration_s" | "recovery_s"): number {
  let max = 0;
  for (const effect of Object.values(fault.effects)) {
    if (typeof effect === "string") continue;
    const val = effect[field];
    if (val !== undefined && val > max) max = val;
  }
  return max;
}

function deadlineReached(completed: number, delay: number): boolean {
  const toleranceSeconds = Math.min(1e-6, Math.max(1e-9, delay * 1e-10));
  return completed > 0 && completed >= delay - toleranceSeconds;
}

type FaultTriggerResult = "triggered" | "precursor_started" | "precursor_running" | "unchanged";

/** Per-fault tracking state for onset/recovery ramps and auto-clear. */
interface FaultState {
  /** Seconds remaining until auto-clear. 0 = no auto-clear (manually cleared or permanent). */
  remaining: number;
  /** Manual activation has not yet been sampled by the evaluator. */
  pendingSample: boolean;
  /** Seconds elapsed since fault triggered. Used for onset ramp fraction. */
  elapsed: number;
  /** Simulated intervals held out of service, only for faults with a repair plan. */
  repairElapsed?: number;
  /** True when fault has been cleared but still ramping down via recovery_s. */
  recovering: boolean;
  /** Seconds elapsed since recovery started. Used for recovery ramp fraction. */
  recoveryElapsed: number;
  /** Maximum recovery_s across all effects. Cached at activation time. */
  recoverySeconds: number;
  /**
   * True while the fault is in its precursor phase: the trigger fired, precursor effects are
   * ramping in, and the fault is not yet active (no event, not in asset.activeFaults).
   */
  precursor: boolean;
  /** Seconds elapsed in the precursor phase. Drives the 0 to 1 precursor ramp. */
  precursorElapsed: number;
}

/**
 * Evaluates fault triggers, manages active fault durations, and applies fault effects
 * to generated member values. Faults can be triggered by member conditions, lifecycle
 * stage, or the external triggerFault() API.
 *
 * Fault effects are applied after generators run, in order: spike, multiplier, offset.
 * Effects ramp linearly over onset_s simulated seconds after trigger and over recovery_s after clear.
 */
class FaultEngine {
  readonly #faultStates = new Map<string, Map<string, FaultState>>();

  #getOrCreateStates(assetId: string): Map<string, FaultState> {
    let states = this.#faultStates.get(assetId);
    if (!states) {
      states = new Map();
      this.#faultStates.set(assetId, states);
    }
    return states;
  }

  #activateFault(
    asset: AssetNode,
    fault: Fault,
    states: Map<string, FaultState>,
    bus: EventBus,
    isManualTrigger: boolean,
  ): void {
    asset.activeFaults.add(fault.name);

    const duration = getMaxEffectField(fault, "duration_s");
    const recoverySeconds = getMaxEffectField(fault, "recovery_s");

    states.set(fault.name, {
      remaining: duration,
      pendingSample: isManualTrigger,
      elapsed: 0,
      recovering: false,
      recoveryElapsed: 0,
      recoverySeconds,
      precursor: false,
      precursorElapsed: 0,
    });

    bus.emit("fault:triggered", {
      assetId: asset.id,
      fault: fault.name,
      effects: { ...fault.effects },
    });
  }

  /**
   * Evaluate all fault triggers for an asset against current member values.
   *
   * Execution order per call:
   * 0. Advance precursor phases; activate faults whose precursor completed
   * 1. Increment elapsed counters and decrement auto-clear counters; auto-clear expired faults
   * 2. Advance recovery ramps; remove completed recoveries
   * 3. For each model fault not already active: check lifecycle_stage, condition, probability
   * 4. Newly triggered faults are added to asset.activeFaults and emitted via bus
   */
  evaluateFaults(
    asset: AssetNode,
    model: CompiledModel,
    rng: SeededRNG,
    bus: EventBus,
    elapsedSeconds = 1,
    repairDelays?: ReadonlyMap<string, number>,
  ): void {
    if (!model.faults) return;

    const states = this.#getOrCreateStates(asset.id);

    const justRecovered = new Set<string>();

    for (const [faultName, state] of states) {
      if (state.precursor) {
        state.precursorElapsed += elapsedSeconds;
        const fault = model.faults.find((f) => f.name === faultName);
        if (fault && state.precursorElapsed >= (fault.precursor?.duration_s ?? 0)) {
          this.#activateFault(asset, fault, states, bus, false);
        }
        continue;
      }

      if (state.recovering) {
        state.recoveryElapsed += elapsedSeconds;
        if (state.recoveryElapsed >= state.recoverySeconds) {
          states.delete(faultName);
          justRecovered.add(faultName);
        }
        continue;
      }

      state.elapsed += elapsedSeconds;
      const pendingSample = state.pendingSample;
      state.pendingSample = false;

      if (state.remaining > 0 && !pendingSample) {
        const delay = repairDelays?.get(faultName);
        if (delay !== undefined && state.repairElapsed !== undefined) {
          const fault = model.faults.find((f) => f.name === faultName);
          if (!fault) continue;
          const duration = getMaxEffectField(fault, "duration_s");
          const completed = deadlineReached(state.repairElapsed, delay)
            ? delay
            : state.repairElapsed;
          state.remaining = duration - completed;
        } else {
          state.remaining -= elapsedSeconds;
        }
        if (state.remaining <= 0) {
          asset.activeFaults.delete(faultName);
          bus.emit("fault:cleared", { assetId: asset.id, fault: faultName });

          if (state.recoverySeconds > 0) {
            state.recovering = true;
            state.recoveryElapsed = 0;
          } else {
            states.delete(faultName);
          }
        }
      }
    }

    const firstTick = asset.previousProcessValues.size === 0;

    for (const fault of model.faults) {
      if (asset.activeFaults.has(fault.name)) continue;
      if (states.has(fault.name)) continue;
      if (justRecovered.has(fault.name)) continue;

      const trigger = fault.trigger;

      if (trigger.lifecycle_stage && asset.lifecycleStage !== trigger.lifecycle_stage) continue;

      if (
        trigger.condition &&
        !evaluateConditionFromProcessValues(
          trigger.condition,
          asset.previousProcessValues,
          asset.members,
        )
      )
        continue;

      if (!trigger.condition && asset.randomFaults === false) continue;

      const probability = -Math.expm1((-trigger.rate_per_hour * elapsedSeconds) / 3600);
      if (rng.next() >= probability) continue;

      if (firstTick) continue;

      if (fault.precursor) {
        states.set(fault.name, createPrecursorState());
      } else {
        this.#activateFault(asset, fault, states, bus, false);
      }
    }
  }

  /**
   * Apply active fault effects to a generated member value.
   * Numeric effects are applied in order: spike (multiplicative), multiplier, offset.
   * String effects (e.g., status = "faulted") override the value directly.
   * Effects ramp linearly over onset_s/recovery_s.
   */
  applyFaultEffects(
    value: MemberScalar,
    memberName: string,
    asset: AssetNode,
    model: CompiledModel,
  ): MemberScalar {
    if (!model.faults) return value;

    const states = this.#faultStates.get(asset.id);
    if (asset.activeFaults.size === 0 && (!states || states.size === 0)) return value;

    let result = value;

    for (const fault of model.faults) {
      const state = states?.get(fault.name);
      if (fault.precursor && typeof result === "number") {
        result = applyPrecursorEffect(result, memberName, fault, state);
      }
      const isActive = asset.activeFaults.has(fault.name);
      const isRecovering = state?.recovering === true;
      if (!isActive && !isRecovering) continue;

      const effect = fault.effects[memberName];
      if (!effect) continue;

      if (typeof effect === "string") {
        if (isRecovering) continue;
        return effect;
      }

      if (typeof result !== "number") continue;

      let fraction: number;
      if (!state) {
        fraction = 1;
      } else if (state.recovering) {
        const rt = effect.recovery_s;
        fraction = rt !== undefined ? Math.max(0, 1 - state.recoveryElapsed / rt) : 0;
      } else {
        const ot = effect.onset_s;
        fraction = ot !== undefined ? Math.min(1, state.elapsed / ot) : 1;
      }

      if (effect.spike !== undefined) {
        result *= 1 + (effect.spike - 1) * fraction;
      }
      if (effect.multiplier !== undefined) {
        result *= 1 + (effect.multiplier - 1) * fraction;
      }
      if (effect.offset !== undefined) {
        result += effect.offset * fraction;
      }
    }

    return result;
  }

  /**
   * Quality imposed on a member by active faults (worst-of). Recovering faults no longer
   * degrade quality. String-override effects carry no quality.
   */
  getFaultQuality(
    memberName: string,
    asset: AssetNode,
    model: CompiledModel,
  ): MemberValue["quality"] {
    let quality: MemberValue["quality"] = "good";
    if (!model.faults || asset.activeFaults.size === 0) return quality;
    for (const fault of model.faults) {
      if (!asset.activeFaults.has(fault.name)) continue;
      const effect = fault.effects[memberName];
      if (!effect || typeof effect === "string" || !effect.quality) continue;
      quality = worstQuality(quality, effect.quality);
    }
    return quality;
  }

  /**
   * Manual triggers activate immediately unless gradual is requested. An immediate trigger
   * promotes a running precursor and restarts a fault that is still recovering; a gradual trigger
   * leaves its timer unchanged. No-op if the fault is already active (or, gradual, recovering).
   */
  triggerFault(asset: AssetNode, fault: Fault, bus: EventBus, gradual = false): FaultTriggerResult {
    if (gradual && !fault.precursor) {
      throw new MiravoError(
        `Fault "${fault.name}" has no precursor.`,
        `Add a 'precursor' block with 'duration_s' and member 'effects' to fault "${fault.name}" in its .asset.yaml model, or inject without --gradual.`,
      );
    }
    if (asset.activeFaults.has(fault.name)) return "unchanged";
    const states = this.#getOrCreateStates(asset.id);
    if (gradual) {
      if (states.get(fault.name)?.precursor === false) return "unchanged";
      if (states.get(fault.name)?.precursor) return "precursor_running";
      states.set(fault.name, createPrecursorState());
      return "precursor_started";
    }
    this.#activateFault(asset, fault, states, bus, true);
    return "triggered";
  }

  /** Cancel every fault still in its precursor phase on an asset. Silent: no fault event had fired. */
  cancelPrecursors(asset: AssetNode): void {
    const states = this.#faultStates.get(asset.id);
    if (!states) return;
    for (const [name, state] of states) {
      if (state.precursor) states.delete(name);
    }
  }

  /**
   * Serialize all in-flight fault states for an asset (both active and recovering).
   * Recovering faults are NOT in asset.activeFaults but their ramp state must be
   * saved so recovery completes correctly after a restart.
   */
  serializeFaultStates(assetId: string): Record<string, FaultState> {
    const states = this.#faultStates.get(assetId);
    if (!states || states.size === 0) return {};
    const out: Record<string, FaultState> = {};
    for (const [name, s] of states) {
      out[name] = {
        remaining: s.remaining,
        pendingSample: s.pendingSample,
        elapsed: s.elapsed,
        ...(s.repairElapsed !== undefined && { repairElapsed: s.repairElapsed }),
        recovering: s.recovering,
        recoveryElapsed: s.recoveryElapsed,
        recoverySeconds: s.recoverySeconds,
        precursor: s.precursor,
        precursorElapsed: s.precursorElapsed,
      };
    }
    return out;
  }

  /**
   * Restore fault state from a persisted snapshot.
   *
   * `persistedFaultState`: full timer state for both active and recovering faults.
   */
  restoreFaultState(
    asset: AssetNode,
    model: CompiledModel,
    persistedFaultState: Record<string, unknown> = {},
  ): void {
    const hasPersisted = Object.keys(persistedFaultState).length > 0;
    if (!model.faults || !hasPersisted) {
      asset.activeFaults.clear();
      return;
    }

    const states = this.#getOrCreateStates(asset.id);
    states.clear();
    asset.activeFaults.clear();

    for (const [faultName, raw] of Object.entries(persistedFaultState)) {
      if (typeof raw !== "object" || raw === null) continue;
      const saved = raw as Record<string, unknown>;
      const fault = model.faults.find((f) => f.name === faultName);
      if (!fault) continue;

      const recovering = typeof saved["recovering"] === "boolean" ? saved["recovering"] : false;
      const precursor = saved["precursor"] === true;
      if (precursor && !fault.precursor) continue;
      states.set(faultName, {
        remaining: typeof saved["remaining"] === "number" ? saved["remaining"] : 0,
        pendingSample: saved["pendingSample"] === true,
        elapsed: typeof saved["elapsed"] === "number" ? saved["elapsed"] : 0,
        ...(typeof saved["repairElapsed"] === "number" && {
          repairElapsed: saved["repairElapsed"],
        }),
        recovering,
        recoveryElapsed:
          typeof saved["recoveryElapsed"] === "number" ? saved["recoveryElapsed"] : 0,
        recoverySeconds:
          typeof saved["recoverySeconds"] === "number" ? saved["recoverySeconds"] : 0,
        precursor,
        precursorElapsed:
          typeof saved["precursorElapsed"] === "number" ? saved["precursorElapsed"] : 0,
      });
      if (!recovering && !precursor) {
        asset.activeFaults.add(faultName);
      }
    }
  }

  /**
   * Manually clear an active fault. Emits "fault:cleared" if the fault was active.
   * A fault still in its precursor phase is cancelled silently (it never emitted a trigger).
   */
  clearFault(asset: AssetNode, faultName: string, bus: EventBus): boolean {
    if (!asset.activeFaults.has(faultName)) {
      const pending = this.#faultStates.get(asset.id);
      return pending?.get(faultName)?.precursor === true && pending.delete(faultName);
    }

    asset.activeFaults.delete(faultName);

    const states = this.#faultStates.get(asset.id);
    if (states) {
      const state = states.get(faultName);
      if (state && state.recoverySeconds > 0) {
        state.recovering = true;
        state.recoveryElapsed = 0;
      } else {
        states.delete(faultName);
      }
    }

    bus.emit("fault:cleared", { assetId: asset.id, fault: faultName });
    return true;
  }

  /** Release only at a substep boundary; otherwise reserve this entire interval for service. */
  advanceRepair(assetId: string, fault: string, delay: number, stepSeconds: number): boolean {
    const state = this.#faultStates.get(assetId)?.get(fault);
    if (!state) return false;
    const completed = state.repairElapsed ?? 0;
    if (deadlineReached(completed, delay)) return true;
    state.repairElapsed = completed + stepSeconds;
    return false;
  }

  /** Remove all fault tracking state for an asset. Called during asset removal. */
  removeAsset(id: string): void {
    this.#faultStates.delete(id);
  }
}

export type { FaultState, FaultTriggerResult, ParsedCondition };
export { FaultEngine, parseCondition };
