import type {
  AssetModel,
  Fault,
  GeneratorConfig,
  InputPortDefinition,
  Lifecycle,
  MemberAccess,
  MemberDataType,
  MemberDefinition,
  MemberKind,
  Method,
  MethodDefinition,
  ObservationEffectConfig,
  ParameterDefinition,
  RuntimeBinding,
} from "@miravo/shared";
import {
  collectExpressionRefs,
  extractParameterReferenceName,
  isRecord,
  MiravoError,
  NUMERIC_DATA_TYPES,
  parseExpression,
} from "@miravo/shared";
import { parseCondition } from "./fault-engine.ts";

interface CompiledMember {
  readonly name: string;
  readonly kind: MemberKind;
  readonly dataType: MemberDataType;
  readonly access: MemberAccess;
  readonly readOnlyWhen: Extract<
    AssetModel["members"][string],
    { kind: "variable" }
  >["read_only_when"];
  readonly unit: string | undefined;
  readonly euRange: readonly [number, number] | undefined;
  readonly enumValues: readonly string[] | undefined;
  readonly generator: GeneratorConfig | undefined;
  readonly binding: RuntimeBinding | undefined;
  readonly defaultValue: number | string | boolean | undefined;
  readonly observationEffects: readonly ObservationEffectConfig[] | undefined;
}

interface CompiledModel {
  readonly name: string;
  readonly namespace: string | undefined;
  readonly description: string | undefined;
  readonly parameters: Record<string, ParameterDefinition> | undefined;
  /** Declared cross-asset input ports (name to definition). */
  readonly inputs: Record<string, InputPortDefinition> | undefined;
  /** Declared drawing kind and headline members. */
  readonly display: AssetModel["display"];
  /** Members in topological evaluation order. */
  readonly members: readonly CompiledMember[];
  /** Fast lookup: member name → CompiledMember. */
  readonly membersByName: ReadonlyMap<string, CompiledMember>;
  /** Only variable members with generators, in evaluation order. For the scheduler. */
  readonly evaluableMembers: readonly CompiledMember[];
  /** Only variable members with runtime bindings, in evaluation order. */
  readonly boundMembers: readonly CompiledMember[];
  /** All member definitions, for adapters. */
  readonly memberDefs: ReadonlyMap<string, MemberDefinition>;
  /** All method definitions, for adapters and tooling. */
  readonly methodDefs: ReadonlyMap<string, MethodDefinition>;
  readonly lifecycle: Lifecycle | undefined;
  /** O(1) stage lookup by name. Populated from lifecycle.stages if present. */
  readonly lifecycleStagesByName: ReadonlyMap<string, Lifecycle["stages"][number]>;
  readonly faults: readonly Fault[] | undefined;
}

class ModelCompilationError extends MiravoError {
  constructor(modelName: string, message: string, fix: string) {
    super(`Model "${modelName}": ${message}`, fix);
    this.name = "ModelCompilationError";
  }
}

function extractMemberDeps(generator: unknown): MemberDependency[] {
  const deps: MemberDependency[] = [];
  walkGeneratorDeps(generator, deps);
  return deps;
}

interface MemberDependency {
  readonly member: string;
  readonly previousTick: boolean;
}

function extractBindingDeps(binding: RuntimeBinding | undefined): MemberDependency[] {
  if (!binding) {
    return [];
  }

  switch (binding.type) {
    case "threshold":
    case "availability-state":
      return [{ member: binding.member, previousTick: false }];
    case "lifecycle-stage":
    case "health-state":
    case "fault-active":
    case "fault-count":
    case "active-fault-code":
      return [];
    default: {
      const _exhaustive: never = binding;
      void _exhaustive;
      return [];
    }
  }
}

function walkGeneratorDeps(generator: unknown, deps: MemberDependency[]): void {
  if (!isRecord(generator)) return;
  if (typeof generator["type"] !== "string") return;

  switch (generator["type"]) {
    case "correlated":
      if (typeof generator["source"] === "string") {
        deps.push({ member: generator["source"], previousTick: false });
      }
      return;
    case "gate":
      if (typeof generator["enabled_member"] === "string") {
        deps.push({ member: generator["enabled_member"], previousTick: false });
      }
      walkInputDeps(generator["input"], deps);
      return;
    case "first-order-lag":
    case "second-order":
    case "transport-delay":
    case "slew-rate-limiter":
    case "integrator":
    case "hysteresis-relay":
      walkInputDeps(generator["input"], deps);
      return;
    case "weighted-sum": {
      const terms = generator["terms"];
      if (Array.isArray(terms)) {
        for (const term of terms) {
          if (isRecord(term)) {
            walkInputDeps(term["input"], deps);
          }
        }
      }
      return;
    }
    case "expression":
      if (typeof generator["expression"] === "string") {
        const refs = collectExpressionRefs(parseExpression(generator["expression"]));
        for (const member of refs.members) deps.push({ member, previousTick: false });
        for (const member of refs.previousMembers) deps.push({ member, previousTick: true });
      }
      return;
    case "health-dependent": {
      const stages = generator["stages"];
      if (isRecord(stages)) {
        for (const stageGen of Object.values(stages)) {
          walkGeneratorDeps(stageGen, deps);
        }
      }
      return;
    }
    default:
      return;
  }
}

function walkInputDeps(input: unknown, deps: MemberDependency[]): void {
  if (!isRecord(input)) return;
  if (typeof input["member"] === "string") {
    deps.push({ member: input["member"], previousTick: false });
  }
  if (typeof input["previous_member"] === "string") {
    deps.push({ member: input["previous_member"], previousTick: true });
  }
  if ("generator" in input) {
    walkGeneratorDeps(input["generator"], deps);
  }
}

function compileModel(model: AssetModel): CompiledModel {
  const modelName = model.model.name;
  const memberEntries = Object.entries(model.members) as Array<
    [string, AssetModel["members"][string]]
  >;

  const memberIndexes = new Map<string, number>();
  for (let i = 0; i < memberEntries.length; i++) {
    const entry = memberEntries[i];
    if (entry) memberIndexes.set(entry[0], i);
  }

  const errors: string[] = [];

  for (const [name, member] of memberEntries) {
    if (member.kind !== "variable" || (!member.generator && !member.binding)) continue;

    if (member.generator && member.binding) {
      errors.push(
        `Member "${name}" defines both "generator" and "binding". Fix: use only one source of value generation.`,
      );
      continue;
    }

    const deps = [
      ...(member.generator ? extractMemberDeps(member.generator) : []),
      ...extractBindingDeps(member.binding),
    ];
    const currentIndex = memberIndexes.get(name);
    if (currentIndex === undefined) continue;

    for (const dep of deps) {
      if (!memberIndexes.has(dep.member)) {
        errors.push(
          `Member "${name}" references "${dep.member}" which is not defined. Fix: Define "${dep.member}" in members.`,
        );
        continue;
      }
      const depIndex = memberIndexes.get(dep.member);
      if (!dep.previousTick && depIndex !== undefined && depIndex >= currentIndex) {
        errors.push(
          `Member "${name}" depends on "${dep.member}" which is defined later (or is itself). Fix: Move "${dep.member}" before "${name}".`,
        );
      }
    }

    if (member.binding?.type === "threshold" || member.binding?.type === "availability-state") {
      const sourceMember = model.members[member.binding.member];
      if (sourceMember && !NUMERIC_DATA_TYPES.has(sourceMember.data_type)) {
        errors.push(
          `Member "${name}" binding references "${member.binding.member}" which has data_type "${sourceMember.data_type}". Threshold-based bindings require a numeric member. Fix: bind to a numeric member.`,
        );
      }
    }
  }

  if (model.lifecycle) {
    for (const stage of model.lifecycle.stages) {
      for (const effectKey of Object.keys(stage.effects)) {
        const target = model.members[effectKey];
        if (!target) {
          errors.push(
            `Lifecycle stage "${stage.name}" has effect on "${effectKey}" which is not a defined member. Fix: Use a valid member name.`,
          );
        } else if (target.kind !== "variable") {
          errors.push(
            `Lifecycle stage "${stage.name}" has effect on "${effectKey}" which is a property. Effects can only target variable members.`,
          );
        }
      }
    }
  }

  if (model.faults) {
    for (const fault of model.faults) {
      for (const effectKey of Object.keys(fault.effects)) {
        const target = model.members[effectKey];
        if (!target) {
          errors.push(
            `Fault "${fault.name}" has effect on "${effectKey}" which is not a defined member. Fix: Use a valid member name.`,
          );
        } else if (target.kind !== "variable") {
          errors.push(
            `Fault "${fault.name}" has effect on "${effectKey}" which is a property. Effects can only target variable members.`,
          );
        }
      }

      for (const effectKey of Object.keys(fault.precursor?.effects ?? {})) {
        const target = model.members[effectKey];
        if (!target) {
          errors.push(
            `Fault "${fault.name}" precursor has effect on "${effectKey}" which is not a defined member. Fix: Use a valid member name.`,
          );
        } else if (target.kind !== "variable") {
          errors.push(
            `Fault "${fault.name}" precursor has effect on "${effectKey}" which is a property. Effects can only target variable members.`,
          );
        }
      }

      if (fault.trigger.condition) {
        const parsedClauses = parseCondition(fault.trigger.condition);
        if (!parsedClauses) {
          errors.push(
            `Fault "${fault.name}" condition "${fault.trigger.condition}" is invalid. Supported syntax is one or more numeric threshold clauses joined by AND, for example "speed_feedback > 500" or "speed_feedback > 500 AND discharge_pressure < 2.5". Fix: Rewrite the condition using only numeric comparisons.`,
          );
        }

        for (const clause of parsedClauses ?? []) {
          const condMember = model.members[clause.memberName];
          if (!condMember) {
            errors.push(
              `Fault "${fault.name}" condition references member "${clause.memberName}" which is not a defined member. Fix: Change the condition to reference an existing numeric member.`,
            );
            continue;
          }
          if (!NUMERIC_DATA_TYPES.has(condMember.data_type)) {
            errors.push(
              `Fault "${fault.name}" condition references member "${clause.memberName}" which has data_type "${condMember.data_type}". Conditions require a numeric member (Double, Float, Int32, UInt16, UInt32). Fix: Change the condition to reference a numeric member.`,
            );
          }
        }
      }
    }
  }

  const parameterNames = new Set(Object.keys(model.parameters ?? {}));

  for (const [name, member] of memberEntries) {
    if (member.kind !== "property") continue;
    if (typeof member.default !== "string") continue;
    const paramName = extractParameterReferenceName(member.default);
    if (paramName !== undefined && !parameterNames.has(paramName)) {
      errors.push(
        `Property "${name}" default references parameter "${paramName}" which is not defined. Fix: Define "${paramName}" under parameters.`,
      );
    }
  }

  if (errors.length > 0) {
    throw new ModelCompilationError(modelName, errors.join("; "), "Fix the issues listed above.");
  }

  const members: CompiledMember[] = [];
  const membersByName = new Map<string, CompiledMember>();
  const evaluableMembers: CompiledMember[] = [];
  const boundMembers: CompiledMember[] = [];
  const memberDefs = new Map<string, MemberDefinition>();
  const methodDefs = new Map<string, MethodDefinition>();

  for (const [name, member] of memberEntries) {
    const compiled: CompiledMember = {
      name,
      kind: member.kind,
      dataType: member.data_type,
      access: member.access,
      readOnlyWhen: member.kind === "variable" ? member.read_only_when : undefined,
      unit: member.unit,
      enumValues: member.enum_values,
      euRange: member.kind === "variable" ? member.eu_range : undefined,
      generator: member.kind === "variable" ? member.generator : undefined,
      binding: member.kind === "variable" ? member.binding : undefined,
      defaultValue: member.default,
      observationEffects: member.kind === "variable" ? member.observation_effects : undefined,
    };

    members.push(compiled);
    membersByName.set(name, compiled);

    if (compiled.kind === "variable" && compiled.generator) {
      evaluableMembers.push(compiled);
    }
    if (compiled.kind === "variable" && compiled.binding) {
      boundMembers.push(compiled);
    }

    memberDefs.set(name, {
      kind: compiled.kind,
      dataType: compiled.dataType,
      access: compiled.access,
      unit: compiled.unit,
      euRange: compiled.euRange,
      enumValues: compiled.enumValues,
      binding: compiled.binding,
    });
  }

  for (const [name, method] of Object.entries(model.methods ?? {})) {
    methodDefs.set(name, compileMethodDefinition(method));
  }

  const lifecycleStagesByName = new Map<string, Lifecycle["stages"][number]>();
  if (model.lifecycle) {
    for (const stage of model.lifecycle.stages) {
      lifecycleStagesByName.set(stage.name, stage);
    }
  }

  return {
    name: modelName,
    namespace: model.model.namespace,
    description: model.model.description,
    parameters: model.parameters,
    inputs: model.inputs,
    display: model.display,
    members,
    membersByName,
    evaluableMembers,
    boundMembers,
    memberDefs,
    methodDefs,
    lifecycle: model.lifecycle,
    lifecycleStagesByName,
    faults: model.faults,
  };
}

function compileMethodDefinition(method: Method): MethodDefinition {
  return {
    description: method.description,
    inputArguments: new Map(Object.entries(method.input_arguments ?? {})),
    outputArguments: new Map(Object.entries(method.output_arguments ?? {})),
    runtime: method.runtime,
  };
}

export type { CompiledMember, CompiledModel };
export { compileModel, ModelCompilationError };
