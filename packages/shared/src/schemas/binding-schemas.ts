import { z } from "zod";
import { IDENTIFIER_REGEX } from "../constants.ts";

export const MemberDataTypeSchema = z.enum([
  "Boolean",
  "Int32",
  "UInt16",
  "UInt32",
  "Double",
  "Float",
  "String",
]);

export const MemberKindSchema = z.enum(["variable", "property"]);
export const MemberAccessSchema = z.enum(["read", "readwrite", "write"]);
export const ComparisonOperatorSchema = z.enum([">", ">=", "<", "<=", "==", "!="]);

const IDENTIFIER_MESSAGE =
  "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.";

export const BindingThresholdSchema = z
  .object({
    type: z.literal("threshold"),
    member: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    operator: ComparisonOperatorSchema,
    threshold: z.number(),
  })
  .strict();

export const BindingLifecycleStageSchema = z
  .object({ type: z.literal("lifecycle-stage") })
  .strict();
export const BindingHealthStateSchema = z.object({ type: z.literal("health-state") }).strict();
export const BindingFaultActiveSchema = z.object({ type: z.literal("fault-active") }).strict();
export const BindingFaultCountSchema = z.object({ type: z.literal("fault-count") }).strict();
export const BindingActiveFaultCodeSchema = z
  .object({
    type: z.literal("active-fault-code"),
    fallback: z.string().default(""),
  })
  .strict();

export const BindingAvailabilityStateSchema = z
  .object({
    type: z.literal("availability-state"),
    member: z.string().regex(IDENTIFIER_REGEX, IDENTIFIER_MESSAGE),
    operator: ComparisonOperatorSchema.default(">"),
    threshold: z.number().default(0),
    running_state: z.string().default("running"),
    stopped_state: z.string().default("stopped"),
    faulted_state: z.string().default("faulted"),
  })
  .strict();

export const RuntimeBindingSchema = z.discriminatedUnion("type", [
  BindingThresholdSchema,
  BindingLifecycleStageSchema,
  BindingHealthStateSchema,
  BindingFaultActiveSchema,
  BindingFaultCountSchema,
  BindingActiveFaultCodeSchema,
  BindingAvailabilityStateSchema,
]);
