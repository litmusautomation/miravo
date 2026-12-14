import type { Lifecycle, MemberScalar, SeededRNG } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import type { EventBus } from "./event-bus.ts";
import type { CompiledModel } from "./model-compiler.ts";

const LIFECYCLE_TRANSITION_RAMP_S = 60;

interface AssetLifecycleState {
  stageDurations: Map<string, number>;
  stageStartHours: number;
  secondsSinceTransition: number;
  previousStage: string | undefined;
  lastMaintenanceHours: number;
  readonly maintenance: Lifecycle["maintenance"];
  readonly stageIntervals: ReadonlyMap<string, number> | undefined;
  readonly repairDelays: ReadonlyMap<string, number> | undefined;
  readonly maintenanceOverride: Lifecycle["maintenance"];
}

/** Lifecycle position that cannot be recomputed from operating hours once maintenance has occurred. */
interface PersistedLifecycleState {
  readonly stageStartHours?: number | undefined;
  readonly lastMaintenanceHours?: number | undefined;
  readonly maintenance?: Lifecycle["maintenance"];
}

/**
 * Tracks per-asset operating hours and health stage transitions
 * (e.g., healthy → degraded → critical). Applies stage-dependent effects
 * (multipliers, offsets) to generated member values with smooth transitions.
 *
 * Each asset's stage durations are randomized at initialization using the
 * provided RNG, so fleet assets degrade at different rates.
 *
 * Stage transitions ramp effects over LIFECYCLE_TRANSITION_RAMP_S to prevent
 * unrealistic step changes in member values at stage boundaries.
 */
class LifecycleEngine {
  readonly #states = new Map<string, AssetLifecycleState>();

  /**
   * Initialize lifecycle tracking for a new asset. Randomizes per-stage
   * durations using the asset RNG and sets the asset to the first stage.
   */
  initializeAsset(
    asset: AssetNode,
    lifecycle: Lifecycle | undefined,
    rng: SeededRNG,
    maintenance?: Lifecycle["maintenance"],
  ): void {
    if (!lifecycle) return;

    const stageDurations = new Map<string, number>();
    for (const stage of lifecycle.stages) {
      const [min, max] = stage.duration_hours;
      const duration = min + rng.next() * (max - min);
      stageDurations.set(stage.name, duration);
    }

    const firstStage = lifecycle.stages[0];
    if (firstStage) {
      asset.lifecycleStage = firstStage.name;
    }

    const plan = maintenance ?? lifecycle.maintenance;
    this.#states.set(asset.id, {
      stageDurations,
      stageStartHours: 0,
      secondsSinceTransition: LIFECYCLE_TRANSITION_RAMP_S,
      previousStage: undefined,
      lastMaintenanceHours: asset.operatingHours,
      maintenance: plan,
      stageIntervals: plan?.after_stage_hours && new Map(Object.entries(plan.after_stage_hours)),
      repairDelays: plan?.repair_after_s && new Map(Object.entries(plan.repair_after_s)),
      maintenanceOverride: maintenance,
    });
  }

  /**
   * Restore persisted lifecycle position after initializeInstance() recreated
   * the per-stage randomized durations for this exact asset ID.
   */
  restoreAsset(
    asset: AssetNode,
    model: CompiledModel,
    operatingHours: number,
    lifecycleStage: string,
    persisted?: PersistedLifecycleState,
  ): void {
    asset.operatingHours = operatingHours;

    if (!model.lifecycle) {
      asset.lifecycleStage = lifecycleStage;
      return;
    }

    const state = this.#states.get(asset.id);
    if (!state) {
      asset.lifecycleStage = lifecycleStage;
      return;
    }

    const stages = model.lifecycle.stages;
    const stageIndex = stages.findIndex((stage) => stage.name === lifecycleStage);
    if (stageIndex === -1) {
      asset.lifecycleStage = lifecycleStage;
      state.stageStartHours = operatingHours;
      return;
    }

    let stageStartHours = persisted?.stageStartHours;
    if (stageStartHours === undefined) {
      stageStartHours = 0;
      for (let idx = 0; idx < stageIndex; idx++) {
        const stage = stages[idx];
        if (!stage) break;
        stageStartHours += state.stageDurations.get(stage.name) ?? 0;
      }
    }

    asset.lifecycleStage = lifecycleStage;
    state.stageStartHours = Math.min(operatingHours, stageStartHours);
    state.lastMaintenanceHours = Math.min(
      operatingHours,
      persisted?.lastMaintenanceHours ?? operatingHours,
    );
    state.secondsSinceTransition = LIFECYCLE_TRANSITION_RAMP_S;
    state.previousStage = undefined;
  }

  /** Lifecycle position needed to restore an asset exactly, including past maintenance. */
  serializeAsset(assetId: string): PersistedLifecycleState | undefined {
    const state = this.#states.get(assetId);
    if (!state) return undefined;
    return {
      stageStartHours: state.stageStartHours,
      lastMaintenanceHours: state.lastMaintenanceHours,
      ...(state.maintenanceOverride ? { maintenance: state.maintenanceOverride } : {}),
    };
  }

  repairDelays(assetId: string): ReadonlyMap<string, number> | undefined {
    return this.#states.get(assetId)?.repairDelays;
  }

  isMaintenanceDue(asset: AssetNode): boolean {
    const state = this.#states.get(asset.id);
    const plan = state?.maintenance;
    if (!state || !plan) return false;
    const stageInterval = state.stageIntervals?.get(asset.lifecycleStage);
    const due =
      (plan.interval_hours !== undefined &&
        asset.operatingHours - state.lastMaintenanceHours >= plan.interval_hours) ||
      (stageInterval !== undefined &&
        asset.operatingHours - state.stageStartHours >= stageInterval);
    if (!due) return false;
    for (const fault of asset.activeFaults) {
      if (state.repairDelays?.has(fault)) return false;
    }
    return true;
  }

  /**
   * Restore an asset to a healthier stage: stage-start hours reset to now, effects ramp back
   * over LIFECYCLE_TRANSITION_RAMP_S, per-stage durations are kept (same asset, same wear rates).
   * Target is `stage`, else the asset's `maintenance.restores_to`, else the first stage.
   * Operating hours (the odometer) are unchanged. Emits "asset:maintenance".
   *
   * @returns false when the asset has no lifecycle or `stage` is unknown.
   */
  maintain(
    asset: AssetNode,
    model: CompiledModel,
    bus: EventBus,
    reason: "manual" | "scheduled",
    stage?: string,
  ): boolean {
    const lifecycle = model.lifecycle;
    const state = this.#states.get(asset.id);
    if (!lifecycle || !state) return false;

    const target = stage ?? state.maintenance?.restores_to ?? lifecycle.stages[0]?.name;
    if (target === undefined || !model.lifecycleStagesByName.has(target)) return false;

    const from = asset.lifecycleStage;
    state.previousStage = from;
    state.secondsSinceTransition = 0;
    state.stageStartHours = asset.operatingHours;
    state.lastMaintenanceHours = asset.operatingHours;
    asset.lifecycleStage = target;

    bus.emit("asset:maintenance", {
      assetId: asset.id,
      from,
      to: target,
      operatingHours: asset.operatingHours,
      reason,
    });
    return true;
  }

  /**
   * Advance an asset's lifecycle by the given elapsed hours.
   * May trigger one or more stage transitions if accumulated hours exceed
   * the current stage's duration. Emits "lifecycle:changed" for each transition.
   * `countAsRunning` skips the `running_member` gate (used to age assets spawned with `startingHours`).
   */
  advanceLifecycle(
    asset: AssetNode,
    model: CompiledModel,
    elapsedHours: number,
    bus: EventBus,
    countAsRunning = false,
  ): void {
    if (!model.lifecycle) return;

    const state = this.#states.get(asset.id);
    if (!state) return;

    const runningMember = model.lifecycle.running_member;
    let running = true;
    if (!countAsRunning && runningMember !== undefined) {
      const process = asset.previousProcessValues.get(runningMember);
      if (process === undefined) {
        const sample = asset.members.get(runningMember);
        running = sample?.quality === "good" && sample.value === true;
      } else {
        running = process === true;
      }
    }
    if (running) asset.operatingHours += elapsedHours;

    if (state.secondsSinceTransition < LIFECYCLE_TRANSITION_RAMP_S) {
      state.secondsSinceTransition = Math.min(
        LIFECYCLE_TRANSITION_RAMP_S,
        state.secondsSinceTransition + elapsedHours * 3600,
      );
    }

    const stages = model.lifecycle.stages;
    let currentIndex = stages.findIndex((s) => s.name === asset.lifecycleStage);
    if (currentIndex === -1) return;

    while (currentIndex < stages.length - 1) {
      const currentStage = stages[currentIndex];
      if (!currentStage) break;
      const duration = state.stageDurations.get(currentStage.name) ?? 0;
      const hoursInStage = asset.operatingHours - state.stageStartHours;

      if (hoursInStage < duration) break;
      const deadline = state.stageIntervals?.get(currentStage.name);
      if (!countAsRunning && deadline !== undefined && deadline <= duration) break;

      state.stageStartHours += duration;
      const nextIndex = currentIndex + 1;
      const nextStage = stages[nextIndex];
      if (!nextStage) break;

      const from = asset.lifecycleStage;
      state.previousStage = from;
      state.secondsSinceTransition = 0;

      asset.lifecycleStage = nextStage.name;
      currentIndex = nextIndex;

      bus.emit("lifecycle:changed", {
        assetId: asset.id,
        from,
        to: nextStage.name,
        operatingHours: asset.operatingHours,
      });
    }
  }

  /**
   * Apply lifecycle stage effects (multipliers, offsets) to a generated member value.
   * Blends between previous and current stage effects during transition ramp.
   *
   * During a transition (secondsSinceTransition < RAMP_S):
   *   fraction = secondsSinceTransition / RAMP_S  (0→1)
   *   effective_multiplier = lerp(old_mult, new_mult, fraction)
   *   effective_offset = lerp(old_offset, new_offset, fraction)
   *
   * @returns The modified value, or the original if no effect applies.
   */
  applyLifecycleEffects(
    value: MemberScalar,
    memberName: string,
    asset: AssetNode,
    model: CompiledModel,
  ): MemberScalar {
    if (!model.lifecycle || typeof value !== "number") return value;

    const state = this.#states.get(asset.id);
    const stage = model.lifecycleStagesByName.get(asset.lifecycleStage);
    if (!stage) return value;

    const currentEffect = stage.effects[memberName];

    if (
      state &&
      state.previousStage !== undefined &&
      state.secondsSinceTransition < LIFECYCLE_TRANSITION_RAMP_S
    ) {
      const fraction = state.secondsSinceTransition / LIFECYCLE_TRANSITION_RAMP_S;
      const prevStage = model.lifecycleStagesByName.get(state.previousStage);
      const prevEffect = prevStage?.effects[memberName];

      const prevMult = prevEffect?.multiplier ?? 1;
      const prevOff = prevEffect?.offset ?? 0;
      const currMult = currentEffect?.multiplier ?? 1;
      const currOff = currentEffect?.offset ?? 0;

      const effectiveMult = prevMult + (currMult - prevMult) * fraction;
      const effectiveOff = prevOff + (currOff - prevOff) * fraction;

      return value * effectiveMult + effectiveOff;
    }

    if (!currentEffect) return value;

    let result = value;
    if (currentEffect.multiplier !== undefined) {
      result *= currentEffect.multiplier;
    }
    if (currentEffect.offset !== undefined) {
      result += currentEffect.offset;
    }
    return result;
  }

  /** Remove lifecycle tracking state for an asset. Called during asset removal. */
  removeAsset(id: string): void {
    this.#states.delete(id);
  }
}

export type { PersistedLifecycleState };
export { LifecycleEngine };
