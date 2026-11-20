import { basename, isAbsolute, relative } from "node:path";
import type { AssetModel, GeneratorConfig, Member, VariableMember } from "@miravo/shared";
import { collectExpressionRefs, parseExpression } from "@miravo/shared";
import type { Diagnostic, ParsedTemplateBundle } from "./types.ts";

interface ModelContext {
  readonly path: string;
  readonly relativePath: string;
  readonly doc: AssetModel;
}

export function checkVibrationCoupling(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (!isVariableWithGenerator(member) || !isVibrationMember(memberName)) continue;

      if (!isOperatingCoupled(model.doc.members, memberName, new Set())) {
        diagnostics.push({
          file: model.relativePath,
          severity: "warning",
          code: "VIBRATION_NOT_COUPLED",
          category: "realism",
          message: `Vibration member "${memberName}" is not coupled to speed or load.`,
          hint: "Wrap vibration in weighted-sum terms that reference speed_feedback, current, load, torque, or power.",
        });
      }
    }
  }

  return diagnostics;
}

export function checkThermalTau(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (!isVariableWithGenerator(member) || !isThermalMember(memberName)) continue;
      if (isThermalBoundaryOrTarget(memberName)) continue;

      const lags = collectGenerators(member.generator).filter((generator) => {
        return generator.type === "first-order-lag";
      });

      if (lags.length === 0 && !inheritsThermalDynamics(model.doc.members, memberName, new Set())) {
        diagnostics.push({
          file: model.relativePath,
          severity: "warning",
          code: "THERMAL_MISSING_INERTIA",
          category: "realism",
          message: `Thermal member "${memberName}" has no first-order-lag inertia.`,
          hint: "Use first-order-lag with tau 60-600s for bearing/winding temperature, or longer for large thermal mass. Members derived from a lagged member or an input port inherit its dynamics. If the process truly has sub-minute dynamics, retain this warning with measured evidence rather than forcing a longer tau.",
        });
        continue;
      }

      const minTau = isGasStreamTemperature(memberName) ? MIN_GAS_STREAM_TAU_S : MIN_THERMAL_TAU_S;
      for (const lag of lags) {
        if (lag.type !== "first-order-lag") continue;
        if (lag.tau < minTau || lag.tau > 7200) {
          diagnostics.push({
            file: model.relativePath,
            severity: "warning",
            code: "THERMAL_TAU_RANGE",
            category: "realism",
            message: `Thermal member "${memberName}" uses first-order-lag tau ${lag.tau}s.`,
            hint: `Typical tau is ${MIN_THERMAL_TAU_S}-600s for equipment temperature, ${MIN_GAS_STREAM_TAU_S}-600s for air, exhaust or flue gas streams, and 300-7200s for room, tank, or large thermal mass. If the process truly has faster or slower dynamics than this range, retain this warning with measured evidence; if the tau is a mistake, correct it — never distort verified dynamics to silence lint.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

export function checkTimetableMrnOverlay(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (!isVariableWithGenerator(member) || isScheduledByDesign(memberName)) continue;

      const generators = collectGenerators(member.generator);
      const hasDeterministicSchedule = generators.some(
        (generator) => generator.type === "timetable" || generator.type === "step",
      );
      const hasMeanRevertingOverlay = generators.some(
        (generator) => generator.type === "mean-reverting-noise",
      );

      if (hasDeterministicSchedule && !hasMeanRevertingOverlay) {
        diagnostics.push({
          file: model.relativePath,
          severity: "warning",
          code: "SCHEDULE_NO_VARIATION",
          category: "realism",
          message: `Scheduled member "${memberName}" repeats with no mean-reverting-noise overlay.`,
          hint: "Wrap timetable/step schedules in weighted-sum with mean-reverting-noise to add cycle-to-cycle variation. Setpoints, demand flags, phase codes and presence flags are deterministic by design and exempt.",
        });
      }
    }
  }

  return diagnostics;
}

export function checkObservationOnReadwrite(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (member.kind !== "variable") continue;
      if (!member.observation_effects || member.access === "read") continue;

      diagnostics.push({
        file: model.relativePath,
        severity: "error",
        code: "OBSERVATION_ON_READWRITE",
        category: "correctness",
        message: `Member "${memberName}" has observation_effects but access "${member.access}".`,
        hint: "Observation effects belong only on read-only sensor members, not commands or setpoints.",
      });
    }
  }

  return diagnostics;
}

export function checkLifecycleStageJump(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    const stageNames = model.doc.lifecycle?.stages.map((stage) => stage.name) ?? [];
    if (stageNames.length < 2) continue;

    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (!isVariableWithGenerator(member)) continue;

      for (const generator of collectGenerators(member.generator)) {
        if (generator.type !== "health-dependent") continue;

        for (let i = 1; i < stageNames.length; i++) {
          const previousStage = stageNames[i - 1];
          const nextStage = stageNames[i];
          if (!previousStage || !nextStage) continue;

          const previousMean = estimateGeneratorMean(generator.stages[previousStage]);
          const nextMean = estimateGeneratorMean(generator.stages[nextStage]);
          if (previousMean === undefined || nextMean === undefined) continue;

          const lower = Math.min(Math.abs(previousMean), Math.abs(nextMean));
          const higher = Math.max(Math.abs(previousMean), Math.abs(nextMean));
          if (lower === 0 || higher / lower <= 2) continue;

          diagnostics.push({
            file: model.relativePath,
            severity: "warning",
            code: "LIFECYCLE_STAGE_JUMP",
            category: "realism",
            message: `Health-dependent member "${memberName}" jumps from ${previousStage} (${previousMean}) to ${nextStage} (${nextMean}).`,
            hint: "Keep adjacent health-dependent stage means within 2x so lifecycle blending stays monotonic.",
          });
        }
      }
    }
  }

  return diagnostics;
}

export function checkObservationScale(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const [memberName, member] of Object.entries(model.doc.members)) {
      if (member.kind !== "variable" || !member.observation_effects) continue;

      const span = member.eu_range ? member.eu_range[1] - member.eu_range[0] : undefined;
      for (const effect of member.observation_effects) {
        if (effect.type === "outlier" && effect.magnitude > 0.5) {
          diagnostics.push({
            file: model.relativePath,
            severity: "warning",
            code: "OBSERVATION_OUTLIER_LARGE",
            category: "realism",
            message: `Member "${memberName}" has outlier magnitude ${effect.magnitude}.`,
            hint: "Keep outlier magnitude <= 0.5; use gap effects for tag dropout.",
          });
        }

        if (span !== undefined && span > 0) {
          const step =
            effect.type === "quantize"
              ? (effect.resolution ?? span / (2 ** (effect.bits ?? 12) - 1))
              : undefined;
          if (step !== undefined && step > span * 0.01) {
            diagnostics.push({
              file: model.relativePath,
              severity: "warning",
              code: "OBSERVATION_QUANTIZE_COARSE",
              category: "realism",
              message: `Member "${memberName}" quantize step ${step} exceeds 1% of eu_range span ${span}.`,
              hint: "Real instruments resolve far finer than 1% of range; use bits >= 8 or a smaller resolution.",
            });
          }
          const band =
            effect.type === "deadband"
              ? (effect.absolute ?? ((effect.percent ?? 0) * span) / 100)
              : undefined;
          if (band !== undefined && band > span * 0.05) {
            diagnostics.push({
              file: model.relativePath,
              severity: "warning",
              code: "OBSERVATION_DEADBAND_WIDE",
              category: "realism",
              message: `Member "${memberName}" deadband ${band} exceeds 5% of eu_range span ${span}.`,
              hint: "A deadband above 5% of range hides real process movement from consumers; reduce it.",
            });
          }
        }

        if (span === undefined || span <= 100 || "scale" in effect) continue;
        if (
          effect.type === "white_noise" ||
          effect.type === "drift" ||
          effect.type === "outlier" ||
          effect.type === "noise_burst"
        ) {
          diagnostics.push({
            file: model.relativePath,
            severity: "warning",
            code: "OBSERVATION_MISSING_SCALE",
            category: "realism",
            message: `Member "${memberName}" has observation_effects on eu_range span ${span} without scale.`,
            hint: "Add scale to keep sensor noise proportional to the operating range, not the full eu_range span.",
          });
        }
      }
    }
  }

  return diagnostics;
}

export function checkFaultRunningGuard(env: ParsedTemplateBundle): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const model of modelContexts(env)) {
    for (const fault of model.doc.faults ?? []) {
      const condition = fault.trigger.condition;
      if (!condition || hasRunningGuard(condition)) continue;

      diagnostics.push({
        file: model.relativePath,
        severity: "warning",
        code: "FAULT_NO_OPERATING_GUARD",
        category: "realism",
        message: `Fault "${fault.name}" condition lacks an operating guard.`,
        hint: "Add a numeric speed/load/current/power guard so process faults cannot trigger while the asset is stopped.",
      });
    }
  }

  return diagnostics;
}

export function runAllRealismRules(env: ParsedTemplateBundle): Diagnostic[] {
  const unique = new Map<string, Diagnostic>();
  for (const diagnostic of [
    ...checkVibrationCoupling(env),
    ...checkThermalTau(env),
    ...checkTimetableMrnOverlay(env),
    ...checkObservationOnReadwrite(env),
    ...checkLifecycleStageJump(env),
    ...checkObservationScale(env),
    ...checkFaultRunningGuard(env),
  ]) {
    unique.set(`${diagnostic.file}\0${diagnostic.severity}\0${diagnostic.message}`, diagnostic);
  }
  return [...unique.values()];
}

function modelContexts(env: ParsedTemplateBundle): readonly ModelContext[] {
  return env.models.map((model) => ({
    path: model.path,
    relativePath: bundleRelativePath(env.bundleRoot, model.path),
    doc: model.doc,
  }));
}

/** Path relative to the bundle root, or absolute when the file lives outside it. */
export function bundleRelativePath(bundleRoot: string, filePath: string): string {
  const rel = relative(bundleRoot, filePath);
  if (rel === "") return basename(filePath);
  return rel.startsWith("..") || isAbsolute(rel) ? filePath : rel;
}

function isVariableWithGenerator(member: Member): member is VariableMember & {
  readonly generator: GeneratorConfig;
} {
  return member.kind === "variable" && member.generator !== undefined;
}

function isVibrationMember(memberName: string): boolean {
  const name = memberName.toLowerCase();
  return name.includes("vibration") || /\bvib(_|-|$)/.test(name);
}

function isThermalMember(memberName: string): boolean {
  const name = memberName.toLowerCase();
  return (
    name.includes("temperature") ||
    name.includes("_temp") ||
    name.endsWith("temp") ||
    name.includes("thermal") ||
    name.includes("winding_temp")
  );
}

const MIN_THERMAL_TAU_S = 60;
const MIN_GAS_STREAM_TAU_S = 10;
const OPERATING_GUARD_REGEX =
  /(^|[^a-z0-9])(speed|rpm|running|run|load|current|power|firing|stage|demand|[a-z]*flow)([^a-z0-9]|$)/i;

/** Air, exhaust and flue gas streams carry little thermal mass: tau of seconds is physical. */
function isGasStreamTemperature(memberName: string): boolean {
  return /(air|gas|exhaust|flue)/i.test(memberName);
}

function isThermalBoundaryOrTarget(memberName: string): boolean {
  return /^(outdoor|ambient)|(_reference|_target|_setpoint|_baseline)$/i.test(memberName);
}

function isScheduledByDesign(memberName: string): boolean {
  return /(setpoint|demand|phase|presence)/i.test(memberName);
}

function isOperatingCoupled(
  members: AssetModel["members"],
  memberName: string,
  seen: Set<string>,
): boolean {
  if (seen.has(memberName)) return false;
  seen.add(memberName);
  const member = members[memberName];
  if (!member || !isVariableWithGenerator(member)) return false;
  return collectMemberRefs(member.generator).some(
    (ref) => isOperatingConditionMember(ref) || isOperatingCoupled(members, ref, seen),
  );
}

function inheritsThermalDynamics(
  members: AssetModel["members"],
  memberName: string,
  seen: Set<string>,
): boolean {
  if (seen.has(memberName)) return false;
  seen.add(memberName);
  const member = members[memberName];
  if (!member || !isVariableWithGenerator(member)) return false;
  if (
    collectGenerators(member.generator).some(
      (generator) => generator.type === "first-order-lag" || generator.type === "second-order",
    ) ||
    collectPortRefs(member.generator).length > 0
  ) {
    return true;
  }
  return collectMemberRefs(member.generator).some((ref) =>
    inheritsThermalDynamics(members, ref, seen),
  );
}

function isOperatingConditionMember(memberName: string): boolean {
  const name = memberName.toLowerCase();
  return (
    name.includes("speed") ||
    name.includes("rpm") ||
    name.includes("current") ||
    name.includes("load") ||
    name.includes("torque") ||
    name.includes("power") ||
    name.includes("flow")
  );
}

function hasRunningGuard(condition: string): boolean {
  return OPERATING_GUARD_REGEX.test(condition);
}

function collectGenerators(generator: GeneratorConfig): readonly GeneratorConfig[] {
  const result: GeneratorConfig[] = [];
  visitGenerator(generator, (item) => result.push(item));
  return result;
}

function collectMemberRefs(generator: GeneratorConfig): readonly string[] {
  const refs: string[] = [];
  visitGenerator(generator, (item) => {
    if (item.type === "correlated") {
      refs.push(item.source);
    }
    if (item.type === "gate") {
      refs.push(item.enabled_member);
    }
    if (item.type === "expression") {
      const expressionRefs = collectExpressionRefs(parseExpression(item.expression));
      refs.push(...expressionRefs.members, ...expressionRefs.previousMembers);
    }
    visitGeneratorInputs(item, (input) => {
      if (typeof input.member === "string") {
        refs.push(input.member);
      }
      if (typeof input.previous_member === "string") {
        refs.push(input.previous_member);
      }
    });
  });
  return refs;
}

function collectPortRefs(generator: GeneratorConfig): readonly string[] {
  const ports: string[] = [];
  visitGenerator(generator, (item) => {
    if (item.type === "expression") {
      ports.push(...collectExpressionRefs(parseExpression(item.expression)).ports);
    }
    visitGeneratorInputs(item, (input) => {
      if (typeof input.port === "string") ports.push(input.port);
    });
  });
  return ports;
}

function visitGenerator(
  generator: GeneratorConfig,
  visitor: (generator: GeneratorConfig) => void,
): void {
  visitor(generator);
  visitGeneratorInputs(generator, (input) => {
    if (isGeneratorConfig(input.generator)) {
      visitGenerator(input.generator, visitor);
    }
  });

  if (generator.type === "health-dependent") {
    for (const stageGenerator of Object.values(generator.stages)) {
      visitGenerator(stageGenerator, visitor);
    }
  }
}

function visitGeneratorInputs(
  generator: GeneratorConfig,
  visitor: (input: GeneratorInputLike) => void,
): void {
  switch (generator.type) {
    case "first-order-lag":
    case "integrator":
    case "transport-delay":
    case "slew-rate-limiter":
    case "second-order":
    case "hysteresis-relay":
    case "gate":
      visitor(generator.input);
      return;
    case "weighted-sum":
      for (const term of generator.terms) {
        visitor(term.input);
      }
      return;
    default:
      return;
  }
}

type GeneratorInputLike = {
  readonly member?: string;
  readonly previous_member?: string;
  readonly param?: string;
  readonly port?: string;
  readonly generator?: unknown;
};

function isGeneratorConfig(value: unknown): value is GeneratorConfig {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { readonly type?: unknown };
  return typeof candidate.type === "string";
}

function estimateGeneratorMean(generator: GeneratorConfig | undefined): number | undefined {
  if (!generator) return undefined;

  switch (generator.type) {
    case "mean-reverting-noise":
      return numberValue(generator.mean);
    case "noise":
    case "sine":
      return numberValue(generator.center);
    case "random-walk":
      return (generator.min + generator.max) / 2;
    case "step":
      return average(generator.values);
    case "timetable":
      return average(generator.points.map((point) => point.value));
    case "ramp":
      return generator.start_value;
    case "impulse":
      return generator.baseline;
    default:
      return undefined;
  }
}

function numberValue(value: number | string): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function average(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
