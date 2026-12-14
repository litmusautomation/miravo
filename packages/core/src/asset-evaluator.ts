import type { GeneratorContext, MemberScalar, MemberValue } from "@miravo/shared";
import type { AssetNode } from "./asset-graph.ts";
import type { EventBus } from "./event-bus.ts";
import { worstQuality } from "./observation/index.ts";
import type {
  AssetEvaluationOptions,
  AssetEvaluationResult,
  SchedulerFaultEngine,
  SchedulerLifecycle,
  SchedulerRuntime,
} from "./scheduler-helpers.ts";
import {
  coerceToDataType,
  evaluateBoundMemberValue,
  writeMemberValue,
} from "./scheduler-helpers.ts";

function invalidateSample(node: AssetNode, name: string, options: AssetEvaluationOptions): void {
  const sample = node.members.get(name);
  if (sample && sample.quality !== "bad") {
    writeMemberValue(node, name, sample.value, options.simulationTime, "bad", options.delta);
  }
}

function previousProcessValues(node: AssetNode): ReadonlyMap<string, MemberScalar> {
  if (node.previousProcessValues.size > 0) return node.previousProcessValues;
  const initial = new Map<string, MemberScalar>();
  for (const [name, sample] of node.members) {
    if (sample.quality === "good") initial.set(name, sample.value);
  }
  return initial;
}

export function evaluateAsset(
  assetId: string,
  node: AssetNode,
  options: AssetEvaluationOptions,
  runtime: SchedulerRuntime,
  lifecycle: SchedulerLifecycle,
  faultEngine: SchedulerFaultEngine,
  bus: EventBus,
  numericParamsCache: WeakMap<
    Readonly<Record<string, number | string | boolean>>,
    Record<string, number>
  >,
): AssetEvaluationResult {
  try {
    const model = runtime.getModel(node.assetType);
    if (!model) return "skipped";

    const assetRng = runtime.getAssetRng(assetId);
    if (!assetRng) return "skipped";

    const generators = runtime.getGenerators(assetId);
    if (!generators) return "skipped";
    const memberOverrides = new Map(runtime.getMemberOverridesSnapshot(assetId));
    if (
      runtime.lines?.isStation(assetId) &&
      node.memberDefs.get("run_command")?.dataType === "Boolean"
    ) {
      if (memberOverrides.get("run_command") !== false)
        memberOverrides.set(
          "run_command",
          runtime.lines.stationRuns(assetId, node.members.get("state_label")?.value),
        );
    }

    let tickParameters = numericParamsCache.get(node.parameters);
    if (!tickParameters) {
      tickParameters = {};
      for (const [k, v] of Object.entries(node.parameters)) {
        if (typeof v === "number") tickParameters[k] = v;
      }
      numericParamsCache.set(node.parameters, tickParameters);
    }

    const inTickMemberValues = new Map<string, MemberScalar>();
    const inTickObservedValues = new Map<string, MemberScalar>();
    const inTickGatedOffMembers = new Set<string>();
    let memberErrored = false;

    if (options.advanceLifecycle) {
      lifecycle.advanceLifecycle(node, model, options.elapsedHours, bus);
      if (!runtime.hasAsset(assetId)) return "skipped";
      if (lifecycle.isMaintenanceDue(node)) {
        runtime.maintainAsset(assetId, { reason: "scheduled" });
        if (!runtime.hasAsset(assetId)) return "skipped";
      }
    }

    if (options.evaluateFaults) {
      const delays = lifecycle.repairDelays(assetId);
      faultEngine.evaluateFaults(node, model, assetRng, bus, options.elapsedSeconds, delays);
      if (!runtime.hasAsset(assetId)) return "skipped";
      if (delays && node.activeFaults.size > 0) {
        const due = [...node.activeFaults].filter((fault) => {
          const delay = delays.get(fault);
          return (
            delay !== undefined &&
            faultEngine.advanceRepair(assetId, fault, delay, options.elapsedSeconds)
          );
        });
        if (
          due.length &&
          runtime.maintainAsset(assetId, { reason: "scheduled", clearFaults: false })
        ) {
          if (!runtime.hasAsset(assetId)) return "skipped";
          for (const fault of due) {
            faultEngine.clearFault(node, fault, bus);
            if (!runtime.hasAsset(assetId)) return "skipped";
          }
        }
      }
    }

    const observationChains = runtime.getObservationChains(assetId);
    const previousProcessValuesForTick = previousProcessValues(node);

    const quality: MemberValue["quality"] = "good";
    for (const member of model.members) {
      if (member.generator || member.binding) continue;

      if (member.kind === "variable") {
        const override =
          member.access === "readwrite" || member.access === "write"
            ? memberOverrides.get(member.name)
            : undefined;
        if (override !== undefined) {
          inTickMemberValues.set(member.name, override);
          inTickObservedValues.set(member.name, override);
          writeMemberValue(
            node,
            member.name,
            override,
            options.simulationTime,
            quality,
            options.delta,
          );
          continue;
        }
      }

      const existing = node.members.get(member.name)?.value;
      if (existing !== undefined) {
        inTickMemberValues.set(member.name, existing);
        inTickObservedValues.set(member.name, existing);
        if (member.kind === "variable") {
          writeMemberValue(
            node,
            member.name,
            existing,
            options.simulationTime,
            quality,
            options.delta,
          );
        }
      }
    }

    for (const member of model.members) {
      if (!runtime.hasAsset(assetId)) break;
      if (member.kind !== "variable") continue;
      if (!member.generator && !member.binding) continue;

      if (member.generator) {
        const override =
          member.access === "readwrite" || member.access === "write"
            ? memberOverrides.get(member.name)
            : undefined;
        if (override !== undefined) {
          inTickMemberValues.set(member.name, override);
          inTickObservedValues.set(member.name, override);
          writeMemberValue(
            node,
            member.name,
            override,
            options.simulationTime,
            quality,
            options.delta,
          );
          continue;
        }

        const generator = generators.get(member.name);
        if (!generator) continue;

        try {
          const context: GeneratorContext = {
            tick: options.tick,
            simulationTime: options.simulationTime,
            parameters: tickParameters,
            currentValue: node.previousMembers.get(member.name),
            memberValues: inTickMemberValues,
            previousProcessValues: previousProcessValuesForTick,
            inputPorts: options.inputPorts,
            lifecycleStage: node.lifecycleStage,
            activeFaults: node.activeFaults,
            rng: assetRng,
            dt: options.elapsedSeconds,
          };

          let value = generator.generate(context);
          value = lifecycle.applyLifecycleEffects(value, member.name, node, model);
          value = faultEngine.applyFaultEffects(value, member.name, node, model);
          value = coerceToDataType(value, member.dataType);

          if (typeof value === "number" && !Number.isFinite(value)) {
            memberErrored = true;
            invalidateSample(node, member.name, options);
            bus.emit("engine:error", {
              error: new Error(
                `Member "${member.name}" on asset "${assetId}" produced ${value}. Skipping write.`,
              ),
              context: `tick=${options.tick}`,
            });
            continue;
          }

          if (!runtime.hasAsset(assetId)) break;

          inTickMemberValues.set(member.name, value);

          if (
            generator.type === "gate" &&
            member.generator?.type === "gate" &&
            inTickMemberValues.get(member.generator.enabled_member) === false
          ) {
            inTickGatedOffMembers.add(member.name);
          }

          let observedValue = value;
          const faultQuality = faultEngine.getFaultQuality(member.name, node, model);
          let memberQuality: MemberValue["quality"] = faultQuality;
          let memberTimestamp = options.simulationTime;
          const gatedOff = inTickGatedOffMembers.has(member.name);
          const chain = observationChains?.get(member.name);
          if (options.applyObservationEffects && chain && typeof value === "number" && !gatedOff) {
            const obsResult = chain.observe(value, context);
            observedValue = obsResult.value;
            memberQuality = worstQuality(faultQuality, obsResult.quality);
            if (obsResult.timestamp !== undefined) {
              memberTimestamp = obsResult.timestamp;
            }
            if (typeof observedValue === "number" && !Number.isFinite(observedValue)) {
              memberErrored = true;
              bus.emit("engine:error", {
                error: new Error(
                  `Observation effect on "${member.name}" asset "${assetId}" produced ${observedValue}. Using process value.`,
                ),
                context: `tick=${options.tick}`,
              });
              observedValue = value;
              memberQuality = "bad";
            }
          }

          if (typeof observedValue === "number" && member.euRange) {
            observedValue = Math.max(member.euRange[0], Math.min(member.euRange[1], observedValue));
          }
          observedValue = coerceToDataType(observedValue, member.dataType);

          inTickObservedValues.set(member.name, observedValue);
          writeMemberValue(
            node,
            member.name,
            observedValue,
            memberTimestamp,
            memberQuality,
            options.delta,
          );
        } catch (err) {
          memberErrored = true;
          invalidateSample(node, member.name, options);
          bus.emit("engine:error", {
            error: err instanceof Error ? err : new Error(String(err)),
            context: `generator="${member.name}" asset="${assetId}" tick=${options.tick}`,
          });
        }
      } else if (member.binding) {
        try {
          const value = evaluateBoundMemberValue(member, node, model, inTickMemberValues);
          if (value === undefined) {
            invalidateSample(node, member.name, options);
            continue;
          }

          inTickMemberValues.set(member.name, value);
          inTickObservedValues.set(member.name, value);
          writeMemberValue(
            node,
            member.name,
            value,
            options.simulationTime,
            quality,
            options.delta,
          );
        } catch (err) {
          memberErrored = true;
          invalidateSample(node, member.name, options);
          bus.emit("engine:error", {
            error: err instanceof Error ? err : new Error(String(err)),
            context: `binding="${member.name}" asset="${assetId}" tick=${options.tick}`,
          });
        }
      }
    }

    if (options.persistPreviousValues && runtime.hasAsset(assetId)) {
      for (const [name, member] of node.members) {
        if (!model.membersByName.has(name)) {
          inTickObservedValues.set(name, member.value);
          if (member.quality === "good") inTickMemberValues.set(name, member.value);
        }
      }
      node.previousMembers.clear();
      for (const [k, v] of inTickObservedValues) {
        node.previousMembers.set(k, v);
      }
      node.previousProcessValues.clear();
      for (const [k, v] of inTickMemberValues) {
        node.previousProcessValues.set(k, v);
      }
    }

    return memberErrored ? "errored" : "ok";
  } catch (err) {
    if (options.persistPreviousValues) node.previousProcessValues.clear();
    for (const name of node.members.keys()) invalidateSample(node, name, options);
    bus.emit("engine:error", {
      error: err instanceof Error ? err : new Error(String(err)),
      context: `asset="${assetId}" tick=${options.tick}`,
    });
    return "errored";
  }
}
