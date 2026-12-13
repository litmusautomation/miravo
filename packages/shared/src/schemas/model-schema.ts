import { z } from "zod";
import { IDENTIFIER_REGEX, MAX_MEMBERS_PER_MODEL, PARAM_REFERENCE_REGEX } from "../constants.ts";
import {
  FaultSchema,
  GeneratorInputSchema,
  GeneratorSchema,
  InputPortDefinitionSchema,
  LifecycleSchema,
  ParameterDefinitionSchema,
} from "./asset-model.ts";
import {
  BindingActiveFaultCodeSchema,
  BindingAvailabilityStateSchema,
  BindingFaultActiveSchema,
  BindingFaultCountSchema,
  BindingHealthStateSchema,
  BindingLifecycleStageSchema,
  BindingThresholdSchema,
  ComparisonOperatorSchema,
  MemberAccessSchema,
  MemberDataTypeSchema,
  MemberKindSchema,
  RuntimeBindingSchema,
} from "./binding-schemas.ts";
import { EngineeringUnitSchema } from "./engineering-units.ts";
import { BoundNumberSchema } from "./infinite-number.ts";
import {
  EnumValuesSchema,
  MethodArgumentSchema,
  MethodRuntimeClearFaultsSchema,
  MethodRuntimeParameterWriteSchema,
  MethodRuntimeResetLifecycleSchema,
  MethodRuntimeSchema,
  MethodRuntimeSetMembersSchema,
  MethodRuntimeSetParametersSchema,
  MethodRuntimeWriteSchema,
  MethodSchema,
  MethodsMapSchema,
} from "./method-schemas.ts";
import {
  collectBindingRefs,
  collectGeneratorRefs,
  exampleValueForDataType,
  isIntegerCompatibleDataType,
  isNumericDataType,
  isScalarCompatibleWithDataType,
  type MemberRef,
  type ParamRefInfo,
  type PortRefInfo,
  validateIntegratorWrapAt,
  validateMemberMetadata,
} from "./model-validation-helpers.ts";
import { ObservationEffectsArraySchema, observationEffectIssues } from "./observation-effects.ts";
import { extractParameterReferenceName } from "./validation-utils.ts";

const IDENTIFIER_MESSAGE =
  "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.";
const RESERVED_ENV_MEMBER_NAMES = new Set([
  "enterprise",
  "site",
  "area",
  "line",
  "asset",
  "prefix",
]);

const paramRef = z.string().regex(PARAM_REFERENCE_REGEX, "Must be a $param.X parameter reference");
const MemberScalarSchema = z.union([z.number(), z.string(), z.boolean()]);

const ModelInfoSchema = z
  .object({
    name: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    description: z.string().optional(),
    namespace: z.string().optional(),
  })
  .strict();

const VariableMemberSchema = z
  .object({
    kind: z.literal("variable"),
    data_type: MemberDataTypeSchema,
    access: MemberAccessSchema,
    read_only_when: z
      .object({ parameter: z.string().min(1), equals: z.number(), fix: z.string().min(1) })
      .strict()
      .optional(),
    unit: EngineeringUnitSchema.optional(),
    enum_values: EnumValuesSchema.optional(),
    eu_range: z
      .tuple([BoundNumberSchema, BoundNumberSchema])
      .refine(([min, max]) => min <= max, {
        message: "eu_range[0] (min) must be <= eu_range[1] (max).",
      })
      .optional(),
    generator: GeneratorSchema.optional(),
    binding: RuntimeBindingSchema.optional(),
    default: MemberScalarSchema.optional(),
    observation_effects: ObservationEffectsArraySchema,
  })
  .strict();

const PropertyMemberSchema = z
  .object({
    kind: z.literal("property"),
    data_type: MemberDataTypeSchema,
    access: MemberAccessSchema,
    unit: EngineeringUnitSchema.optional(),
    enum_values: EnumValuesSchema.optional(),
    default: z.union([MemberScalarSchema, paramRef]).optional(),
  })
  .strict();

/** How the console draws this model: up to three headline numbers. */
const ModelDisplaySchema = z
  .object({
    headline: z.array(z.string()).optional(),
  })
  .strict();

const MemberSchema = z.discriminatedUnion("kind", [VariableMemberSchema, PropertyMemberSchema]);

interface AssetModelValidationLimits {
  readonly maxMembersPerModel?: number | undefined;
}

function createMembersMapSchema(maxMembersPerModel: number) {
  return z
    .record(z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE), MemberSchema)
    .refine((members) => Object.keys(members).length >= 1, {
      message: "Members map must have at least 1 member.",
    })
    .refine((members) => Object.keys(members).length <= maxMembersPerModel, {
      message: `Members map must have at most ${maxMembersPerModel} members.`,
    })
    .refine((members) => !Object.keys(members).some((key) => RESERVED_ENV_MEMBER_NAMES.has(key)), {
      message: "Member names cannot use reserved env keys: enterprise/site/area/line/asset/prefix",
    });
}

function createAssetModelSchema(limits: AssetModelValidationLimits = {}) {
  const maxMembersPerModel = limits.maxMembersPerModel ?? MAX_MEMBERS_PER_MODEL;
  const MembersMapSchema = createMembersMapSchema(maxMembersPerModel);

  return z
    .object({
      schema_version: z.literal("2"),
      model: ModelInfoSchema,
      display: ModelDisplaySchema.optional(),
      parameters: z.record(z.string(), ParameterDefinitionSchema).optional(),
      inputs: z
        .record(z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE), InputPortDefinitionSchema)
        .optional(),
      members: MembersMapSchema,
      methods: MethodsMapSchema.optional(),
      lifecycle: LifecycleSchema.optional(),
      faults: z.array(FaultSchema).optional(),
    })
    .strict()
    .superRefine((model, ctx) => {
      const memberNames = Object.keys(model.members);
      const memberIndexes = new Map<string, number>();
      for (let i = 0; i < memberNames.length; i++) {
        const name = memberNames[i];
        if (name !== undefined) {
          memberIndexes.set(name, i);
        }
      }

      const runningMember = model.lifecycle?.running_member;
      if (runningMember !== undefined && model.members[runningMember]?.data_type !== "Boolean") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["lifecycle", "running_member"],
          message: `Lifecycle running_member "${runningMember}" must name a Boolean member of this model. Fix: define that Boolean member or change running_member.`,
        });
      }

      const hoursMember = model.lifecycle?.hours_member;
      const hoursDef = hoursMember === undefined ? undefined : model.members[hoursMember];
      if (
        hoursMember !== undefined &&
        (hoursDef === undefined ||
          !("generator" in hoursDef) ||
          hoursDef.generator?.type !== "integrator")
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["lifecycle", "hours_member"],
          message: `Lifecycle hours_member "${hoursMember}" must name a member with an integrator generator. Fix: define that member or change hours_member.`,
        });
      } else if (
        hoursDef !== undefined &&
        "generator" in hoursDef &&
        hoursDef.generator?.type === "integrator" &&
        typeof hoursDef.generator.initial_value !== "number"
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["members", hoursMember as string, "generator", "initial_value"],
          message: `Lifecycle hours_member "${hoursMember}" needs a numeric initial_value so starting_hours can offset it. Fix: replace the parameter reference with a number.`,
        });
      }

      const parameterNames = new Set(Object.keys(model.parameters ?? {}));
      const numericParameterNames = new Set(
        Object.entries(model.parameters ?? {})
          .filter(([, def]) => def.type === "float" || def.type === "int")
          .map(([name]) => name),
      );

      const portNames = new Set(Object.keys(model.inputs ?? {}));
      for (const portName of portNames) {
        let collidesWith: "member" | "parameter";
        if (memberIndexes.has(portName)) collidesWith = "member";
        else if (parameterNames.has(portName)) collidesWith = "parameter";
        else continue;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["inputs", portName],
          message: `Input port "${portName}" has the same name as a ${collidesWith}. Fix: Rename the port (for example "${portName}_in") so port, member and parameter names stay distinct.`,
        });
      }

      for (const [portName, port] of Object.entries(model.inputs ?? {})) {
        if (port.medium !== undefined && port.flow === undefined) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["inputs", portName, "medium"],
            message: `Input port "${portName}" sets medium '${port.medium}' without a flow. Fix: add flow: in or flow: out, or remove medium.`,
          });
        }
      }

      const headline = model.display?.headline;
      if (headline !== undefined) {
        const numericMembers = memberNames.filter((name) => {
          const member = model.members[name];
          return member?.kind === "variable" && isNumericDataType(member.data_type);
        });
        const bad = headline.filter((name) => !numericMembers.includes(name));
        if (
          headline.length < 1 ||
          headline.length > 3 ||
          new Set(headline).size !== headline.length
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["display", "headline"],
            message: `display.headline must list 1 to 3 distinct member names. Fix: choose from the numeric members of model '${model.model.name}': ${numericMembers.join(", ")}.`,
          });
        } else if (bad.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["display", "headline"],
            message: `display.headline '${bad[0]}' is not a numeric member of model '${model.model.name}'. Fix: choose from the numeric members: ${numericMembers.join(", ")}.`,
          });
        }
      }

      for (let i = 0; i < memberNames.length; i++) {
        const memberName = memberNames[i];
        if (memberName === undefined) continue;
        const member = model.members[memberName] as z.infer<typeof MemberSchema> | undefined;
        if (!member) continue;

        validateMemberMetadata(member, ctx, ["members", memberName]);

        if (member.kind === "variable" && member.read_only_when) {
          const { parameter } = member.read_only_when;
          if (!numericParameterNames.has(parameter)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["members", memberName, "read_only_when", "parameter"],
              message: `Invalid write guard parameter "${parameter}". Fix: name a declared int or float parameter.`,
            });
          }
        }

        if (
          member.kind === "variable" &&
          member.generator !== undefined &&
          member.binding !== undefined
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["members", memberName, "binding"],
            message:
              'Variable members cannot define both "generator" and "binding". Fix: keep one source of value generation.',
          });
        }

        if (
          member.kind === "variable" &&
          member.binding !== undefined &&
          member.access !== "read"
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["members", memberName, "access"],
            message:
              'Variable members with a "binding" must use access "read". Fix: change access to "read" or remove the binding.',
          });
        }

        if (member.kind !== "variable" || (!member.generator && !member.binding)) continue;

        const memberRefs: MemberRef[] = [];
        const paramRefInfos: ParamRefInfo[] = [];
        const portRefInfos: PortRefInfo[] = [];
        const basePath = ["members", memberName, "generator"] as const;

        if (member.generator) {
          collectGeneratorRefs(member.generator, basePath, memberRefs, paramRefInfos, portRefInfos);
        }
        if (member.binding) {
          collectBindingRefs(member.binding, ["members", memberName, "binding"], memberRefs);
        }

        if (member.generator) {
          validateIntegratorWrapAt(member.generator, basePath, ctx);

          if (member.data_type === "Boolean" && member.generator.type !== "gate") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["members", memberName, "generator"],
              message: `Member "${memberName}" is Boolean but its ${member.generator.type} generator produces numbers, which OPC UA and Modbus reject. Fix: replace the generator with binding: { type: threshold, member: <numeric member>, operator: ">", threshold: 0 }, or make it data_type: Double.`,
            });
          }

          if (member.generator.type === "gate") {
            const enabledMember = model.members[member.generator.enabled_member];
            if (enabledMember && enabledMember.data_type !== "Boolean") {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["members", memberName, "generator", "enabled_member"],
                message: `Gate generator for "${memberName}" references "${member.generator.enabled_member}", but "${member.generator.enabled_member}" is not Boolean. Fix: use a Boolean command/state member for enabled_member.`,
              });
            }

            if (
              !isScalarCompatibleWithDataType(member.generator.disabled_value, member.data_type)
            ) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["members", memberName, "generator", "disabled_value"],
                message: `Gate generator disabled_value for "${memberName}" does not match data_type "${member.data_type}". Fix: use a compatible disabled_value literal.`,
              });
            }
          }
        }

        for (const ref of memberRefs) {
          const sourceIndex = memberIndexes.get(ref.member);
          if (sourceIndex === undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...ref.path],
              message: `Member "${memberName}" references member "${ref.member}", but "${ref.member}" is not defined. Fix: Define "${ref.member}" in members, or change the reference to a parameter.`,
            });
            continue;
          }

          if (!ref.previousTick && sourceIndex >= i) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...ref.path],
              message: `Member "${memberName}" references member "${ref.member}" which is defined later (or is itself). Members are evaluated in declaration order. Fix: Move "${ref.member}" above "${memberName}".`,
            });
          }
        }

        for (const ref of portRefInfos) {
          if (portNames.has(ref.port)) continue;
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...ref.path],
            message: `Member "${memberName}" reads input port "${ref.port}", but "${ref.port}" is not declared. Fix: Declare it under inputs (for example inputs: { ${ref.port}: { default: 0 } }), or use { member: ... } / { param: ... }.`,
          });
        }

        for (const ref of paramRefInfos) {
          if (!parameterNames.has(ref.param)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...ref.path],
              message: `Member "${memberName}" references parameter "${ref.param}", but "${ref.param}" is not defined. Fix: Define "${ref.param}" under parameters, or replace "$param.${ref.param}" with a literal value.`,
            });
          } else if (!numericParameterNames.has(ref.param)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...ref.path],
              message: `Member "${memberName}" references parameter "${ref.param}" in a numeric position, but "${ref.param}" has type "${model.parameters?.[ref.param]?.type}". Only float and int parameters can be used as generator coefficients or inputs. Fix: Change "${ref.param}" to type "float" or "int".`,
            });
          }
        }

        if (member.binding) {
          switch (member.binding.type) {
            case "threshold":
              if (member.data_type !== "Boolean") {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["members", memberName, "data_type"],
                  message:
                    'Members using binding.type "threshold" must use data_type "Boolean". Fix: change data_type to "Boolean".',
                });
              }
              validateBindingSourceIsNumeric(memberName, member.binding.member, model, ctx, [
                "members",
                memberName,
                "binding",
                "member",
              ]);
              break;
            case "availability-state":
              if (member.data_type !== "String") {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["members", memberName, "data_type"],
                  message:
                    'Members using binding.type "availability-state" must use data_type "String". Fix: change data_type to "String".',
                });
              }
              validateBindingSourceIsNumeric(memberName, member.binding.member, model, ctx, [
                "members",
                memberName,
                "binding",
                "member",
              ]);
              break;
            case "lifecycle-stage":
            case "health-state":
            case "active-fault-code":
              if (member.data_type !== "String") {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["members", memberName, "data_type"],
                  message: `Members using binding.type "${member.binding.type}" must use data_type "String". Fix: change data_type to "String".`,
                });
              }
              break;
            case "fault-active":
              if (member.data_type !== "Boolean") {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["members", memberName, "data_type"],
                  message:
                    'Members using binding.type "fault-active" must use data_type "Boolean". Fix: change data_type to "Boolean".',
                });
              }
              break;
            case "fault-count":
              if (
                member.data_type !== "Int32" &&
                member.data_type !== "UInt16" &&
                member.data_type !== "UInt32"
              ) {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ["members", memberName, "data_type"],
                  message:
                    'Members using binding.type "fault-count" must use an integer data_type (Int32, UInt16, or UInt32). Fix: change data_type to an integer type.',
                });
              }
              break;
            default: {
              const _exhaustive: never = member.binding;
              void _exhaustive;
            }
          }
        }

        if (member.kind === "variable" && member.observation_effects) {
          if (!isNumericDataType(member.data_type)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["members", memberName, "observation_effects"],
              message: `Observation effects on "${memberName}" require a numeric data_type (Double, Float, Int32, UInt16, or UInt32). Member has data_type "${member.data_type}", which cannot be degraded by noise, gaps, or drift. Fix: remove observation_effects, or change data_type to a numeric type.`,
            });
          }

          if (member.access !== "read") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["members", memberName, "observation_effects"],
              message: `Observation effects on "${memberName}" require access "read". Observation effects corrupt values — they must not be applied to command targets or setpoints. Fix: change access to "read" or remove observation_effects.`,
            });
          }

          for (let ei = 0; ei < member.observation_effects.length; ei++) {
            const effect = member.observation_effects[ei];
            if (!effect) continue;

            const needsScale =
              (effect.type === "white_noise" ||
                effect.type === "drift" ||
                effect.type === "outlier" ||
                effect.type === "noise_burst") &&
              !("scale" in effect && effect.scale !== undefined);

            if (needsScale && !member.eu_range) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["members", memberName, "observation_effects", ei],
                message: `Member "${memberName}" uses relative observation effect "${effect.type}" but has no eu_range and no explicit scale. Fix: add eu_range: [min, max] to the member, or add scale: <number> to the effect.`,
              });
            }
          }

          for (const issue of observationEffectIssues(
            member.observation_effects,
            member.eu_range,
            memberName,
          )) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["members", memberName, "observation_effects", issue.index],
              message: issue.message,
            });
          }
        }
      }

      function addEffectTargetIssue(
        effectKey: string,
        path: readonly (string | number)[],
        contextName: string,
      ): void {
        if (!memberIndexes.has(effectKey)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...path],
            message: `${contextName} has effect on "${effectKey}", but "${effectKey}" is not a defined member. Fix: Change "${effectKey}" to a valid member name.`,
          });
          return;
        }
        const member = model.members[effectKey];
        if (member && member.kind !== "variable") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...path],
            message: `${contextName} has effect on "${effectKey}", but "${effectKey}" is a property (kind: "property"). Effects can only target variable members.`,
          });
        }
      }

      if (model.lifecycle) {
        for (const name of Object.keys(model.lifecycle.maintenance?.repair_after_s ?? {})) {
          if (!model.faults?.some((fault) => fault.name === name))
            ctx.addIssue({
              code: "custom",
              path: ["lifecycle", "maintenance", "repair_after_s", name],
              message: `Unknown repair fault "${name}". Use a fault declared by this model.`,
            });
        }
        const path: readonly (string | number)[] = ["lifecycle", "stages"];
        for (const stage of model.lifecycle.stages) {
          for (const effectKey of Object.keys(stage.effects)) {
            addEffectTargetIssue(effectKey, path, `Lifecycle stage "${stage.name}"`);
          }
        }
      }

      if (model.faults) {
        const seenFaultNames = new Set<string>();
        for (let fi = 0; fi < model.faults.length; fi++) {
          const fault = model.faults[fi];
          if (!fault) continue;

          if (seenFaultNames.has(fault.name)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["faults", fi, "name"],
              message: `Fault names must be unique. Duplicate "${fault.name}". Fix: Rename one fault so each fault has a unique name.`,
            });
          }
          seenFaultNames.add(fault.name);

          const effect = fault.production_effect;
          if (effect && effect !== "stop" && "derate" in effect && effect.when) {
            const { parameter } = effect.when;
            if (!numericParameterNames.has(parameter)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ["faults", fi, "production_effect", "when", "parameter"],
                message: `Invalid derate parameter "${parameter}". Fix: name a declared int or float parameter.`,
              });
            }
          }

          const path = ["faults", fi, "effects"] as const;
          for (const effectKey of Object.keys(fault.effects)) {
            addEffectTargetIssue(effectKey, path, `Fault "${fault.name}"`);
          }
          for (const effectKey of Object.keys(fault.precursor?.effects ?? {})) {
            addEffectTargetIssue(
              effectKey,
              ["faults", fi, "precursor", "effects"],
              `Fault "${fault.name}" precursor`,
            );
          }
        }
      }

      for (const memberName of memberNames) {
        const member = model.members[memberName];
        if (!member || member.kind !== "property") continue;
        if (typeof member.default !== "string") continue;
        const paramName = extractParameterReferenceName(member.default);
        if (paramName !== undefined && !parameterNames.has(paramName)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["members", memberName, "default"],
            message: `Property "${memberName}" default references parameter "${paramName}", but "${paramName}" is not defined. Fix: Define "${paramName}" under parameters, or use a literal value.`,
          });
        }
      }

      if (model.methods) {
        for (const [methodName, method] of Object.entries(model.methods)) {
          validateMethodArguments(methodName, method.input_arguments, ctx, [
            "methods",
            methodName,
            "input_arguments",
          ]);
          validateMethodArguments(methodName, method.output_arguments, ctx, [
            "methods",
            methodName,
            "output_arguments",
          ]);
          validateMethodRuntime(methodName, method, model, ctx, ["methods", methodName, "runtime"]);
        }
      }
    });
}

function validateBindingSourceIsNumeric(
  memberName: string,
  sourceMemberName: string,
  model: z.infer<typeof AssetModelSchema>,
  ctx: z.RefinementCtx,
  path: readonly (string | number)[],
): void {
  const sourceMember = model.members[sourceMemberName];
  if (!sourceMember) {
    return;
  }

  if (!isNumericDataType(sourceMember.data_type)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...path],
      message: `Member "${memberName}" binding references "${sourceMemberName}", but "${sourceMemberName}" is not numeric. Fix: bind to a numeric member or change the source member data_type.`,
    });
  }
}

function validateMethodArguments(
  methodName: string,
  argumentsMap: z.infer<typeof MethodSchema>["input_arguments"] | undefined,
  ctx: z.RefinementCtx,
  basePath: readonly (string | number)[],
): void {
  if (!argumentsMap) {
    return;
  }

  for (const [argumentName, argument] of Object.entries(argumentsMap)) {
    if (
      argument.unit !== undefined &&
      (argument.data_type === "Boolean" || argument.data_type === "String")
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...basePath, argumentName, "unit"],
        message: `Method "${methodName}" argument "${argumentName}" uses data_type "${argument.data_type}" and must not declare an engineering unit. Fix: remove the unit or use a numeric data_type.`,
      });
    }

    if (argument.enum_values && argument.data_type !== "String") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...basePath, argumentName, "enum_values"],
        message: `Method "${methodName}" argument "${argumentName}" can only use enum_values with data_type "String". Fix: remove enum_values or change the data_type.`,
      });
    }
  }
}

function validateMethodRuntime(
  methodName: string,
  method: z.infer<typeof MethodSchema>,
  model: z.infer<typeof AssetModelSchema>,
  ctx: z.RefinementCtx,
  basePath: readonly (string | number)[],
): void {
  const runtime = method.runtime;
  if (!runtime) {
    return;
  }

  switch (runtime.type) {
    case "clear-faults":
      return;
    case "reset-lifecycle": {
      if (!model.lifecycle) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...basePath],
          message: `Method "${methodName}" uses runtime "reset-lifecycle" but the model has no lifecycle. Fix: add a lifecycle block or remove the method.`,
        });
        return;
      }
      const stageNames = model.lifecycle.stages.map((stage) => stage.name);
      if (runtime.stage !== undefined && !stageNames.includes(runtime.stage)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...basePath, "stage"],
          message: `Method "${methodName}" stage "${runtime.stage}" is not a lifecycle stage. Fix: use one of [${stageNames.join(", ")}].`,
        });
      }
      return;
    }
    case "set-parameters":
      for (let index = 0; index < runtime.writes.length; index++) {
        const write = runtime.writes[index];
        if (!write) {
          continue;
        }
        const writePath = [...basePath, "writes", index];
        const parameter = model.parameters?.[write.parameter];
        if (!parameter) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "parameter"],
            message: `Method "${methodName}" runtime targets parameter "${write.parameter}", but "${write.parameter}" is not defined. Fix: target a declared parameter.`,
          });
          continue;
        }

        if (parameter.type !== "float" && parameter.type !== "int") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "parameter"],
            message: `Method "${methodName}" runtime targets parameter "${write.parameter}" of type "${parameter.type}". Fix: use set-parameters only with float or int parameters.`,
          });
          continue;
        }

        if ("argument" in write) {
          const argument = method.input_arguments?.[write.argument];
          if (!argument) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...writePath, "argument"],
              message: `Method "${methodName}" runtime references input argument "${write.argument}", but that argument is not defined. Fix: declare the input argument or use a literal value.`,
            });
            continue;
          }

          if (!isNumericDataType(argument.data_type)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...writePath, "argument"],
              message: `Method "${methodName}" runtime argument "${write.argument}" must be numeric to write parameter "${write.parameter}". Fix: use Double, Float, Int32, UInt16, or UInt32.`,
            });
          }

          if (parameter.type === "int" && !isIntegerCompatibleDataType(argument.data_type)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...writePath, "argument"],
              message: `Method "${methodName}" runtime argument "${write.argument}" uses data_type "${argument.data_type}" but parameter "${write.parameter}" is type "int". Fix: use Int32, UInt16, or UInt32 so runtime writes stay integer-safe.`,
            });
          }
          continue;
        }

        if (parameter.type === "int" && !Number.isSafeInteger(write.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "value"],
            message: `Method "${methodName}" runtime literal for integer parameter "${write.parameter}" must be a safe integer. Fix: use a whole-number literal.`,
          });
        }
      }
      return;
    case "set-members":
      for (let index = 0; index < runtime.writes.length; index++) {
        const write = runtime.writes[index];
        if (!write) {
          continue;
        }
        const writePath = [...basePath, "writes", index];
        const member = model.members[write.member];
        if (!member) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "member"],
            message: `Method "${methodName}" runtime targets member "${write.member}", but "${write.member}" is not defined. Fix: target a declared member.`,
          });
          continue;
        }

        if (member.kind !== "variable") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "member"],
            message: `Method "${methodName}" runtime targets "${write.member}", but "${write.member}" is a property. Fix: target a writable variable member.`,
          });
        }

        if (member.access !== "readwrite" && member.access !== "write") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "member"],
            message: `Method "${methodName}" runtime targets "${write.member}", but "${write.member}" is not writable. Fix: set access to "readwrite" or "write".`,
          });
        }

        if (member.kind === "variable" && member.binding) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "member"],
            message: `Method "${methodName}" runtime targets "${write.member}", but bound members are computed at runtime. Fix: write to a command/setpoint member without a binding.`,
          });
        }

        if ("argument" in write) {
          const argument = method.input_arguments?.[write.argument];
          if (!argument) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...writePath, "argument"],
              message: `Method "${methodName}" runtime references input argument "${write.argument}", but that argument is not defined. Fix: declare the input argument or use a literal value.`,
            });
            continue;
          }

          if (
            !isScalarCompatibleWithDataType(
              exampleValueForDataType(argument.data_type),
              member.data_type,
            )
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [...writePath, "argument"],
              message: `Method "${methodName}" runtime argument "${write.argument}" uses data_type "${argument.data_type}" which does not match target member "${write.member}" data_type "${member.data_type}". Fix: align the argument and target member data types.`,
            });
          }

          if (argument.enum_values && member.enum_values) {
            const invalidValues = argument.enum_values.filter(
              (value) => !member.enum_values?.includes(value),
            );
            if (invalidValues.length > 0) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: [...writePath, "argument"],
                message: `Method "${methodName}" runtime argument "${write.argument}" allows values [${invalidValues.join(", ")}] that are not valid for target member "${write.member}". Fix: align enum_values between the argument and target member.`,
              });
            }
          }
          continue;
        }

        if (!isScalarCompatibleWithDataType(write.value, member.data_type)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "value"],
            message: `Method "${methodName}" runtime literal for "${write.member}" does not match data_type "${member.data_type}". Fix: use a compatible literal value.`,
          });
        }

        if (
          member.enum_values &&
          typeof write.value === "string" &&
          !member.enum_values.includes(write.value)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [...writePath, "value"],
            message: `Method "${methodName}" runtime literal "${write.value}" is not allowed for member "${write.member}". Fix: use one of [${member.enum_values.join(", ")}].`,
          });
        }
      }
      return;
    default: {
      const _exhaustive: never = runtime;
      void _exhaustive;
    }
  }
}

const AssetModelSchema = createAssetModelSchema();

export {
  AssetModelSchema,
  BindingActiveFaultCodeSchema,
  BindingAvailabilityStateSchema,
  BindingFaultActiveSchema,
  BindingFaultCountSchema,
  BindingHealthStateSchema,
  BindingLifecycleStageSchema,
  BindingThresholdSchema,
  ComparisonOperatorSchema,
  createAssetModelSchema,
  GeneratorInputSchema,
  GeneratorSchema,
  isScalarCompatibleWithDataType,
  MemberAccessSchema,
  MemberDataTypeSchema,
  MemberKindSchema,
  MemberSchema,
  MethodArgumentSchema,
  MethodRuntimeClearFaultsSchema,
  MethodRuntimeParameterWriteSchema,
  MethodRuntimeResetLifecycleSchema,
  MethodRuntimeSchema,
  MethodRuntimeSetMembersSchema,
  MethodRuntimeSetParametersSchema,
  MethodRuntimeWriteSchema,
  MethodSchema,
  MethodsMapSchema,
  ModelInfoSchema,
  PropertyMemberSchema,
  RuntimeBindingSchema,
  VariableMemberSchema,
};

export type GeneratorConfig = z.infer<typeof GeneratorSchema>;
