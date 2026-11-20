import { z } from "zod";
import { IDENTIFIER_REGEX } from "../constants.ts";
import { MemberDataTypeSchema } from "./binding-schemas.ts";
import { EngineeringUnitSchema } from "./engineering-units.ts";

const IDENTIFIER_MESSAGE =
  "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.";

export const EnumValuesSchema = z.array(z.string().min(1)).min(1);

export const MethodArgumentSchema = z
  .object({
    data_type: MemberDataTypeSchema,
    unit: EngineeringUnitSchema.optional(),
    description: z.string().optional(),
    enum_values: EnumValuesSchema.optional(),
  })
  .strict();

export const MethodRuntimeWriteSchema = z.union([
  z
    .object({
      member: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
      value: z.union([z.number(), z.string(), z.boolean()]),
    })
    .strict(),
  z
    .object({
      member: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
      argument: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    })
    .strict(),
]);

export const MethodRuntimeSetMembersSchema = z
  .object({
    type: z.literal("set-members"),
    writes: z.array(MethodRuntimeWriteSchema).min(1),
  })
  .strict();

export const MethodRuntimeParameterWriteSchema = z.union([
  z
    .object({
      parameter: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
      value: z.number(),
    })
    .strict(),
  z
    .object({
      parameter: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
      argument: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    })
    .strict(),
]);

export const MethodRuntimeSetParametersSchema = z
  .object({
    type: z.literal("set-parameters"),
    writes: z.array(MethodRuntimeParameterWriteSchema).min(1),
  })
  .strict();

export const MethodRuntimeClearFaultsSchema = z
  .object({ type: z.literal("clear-faults") })
  .strict();

/** Maintenance action: restore the lifecycle stage (default: first stage) and optionally clear faults. */
export const MethodRuntimeResetLifecycleSchema = z
  .object({
    type: z.literal("reset-lifecycle"),
    stage: z.string().min(1).optional(),
    clear_faults: z.boolean().optional(),
  })
  .strict();

export const MethodRuntimeSchema = z.discriminatedUnion("type", [
  MethodRuntimeSetMembersSchema,
  MethodRuntimeSetParametersSchema,
  MethodRuntimeClearFaultsSchema,
  MethodRuntimeResetLifecycleSchema,
]);

export const MethodSchema = z
  .object({
    description: z.string().optional(),
    input_arguments: z
      .record(z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE), MethodArgumentSchema)
      .optional(),
    output_arguments: z
      .record(z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE), MethodArgumentSchema)
      .optional(),
    runtime: MethodRuntimeSchema.optional(),
  })
  .strict();

export const MethodsMapSchema = z.record(
  z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
  MethodSchema,
);
