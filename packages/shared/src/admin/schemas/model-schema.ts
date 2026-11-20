import { z } from "zod";
import type { ModelSchema } from "../../types.ts";
import { EuRangeSchema, MemberScalarValueSchema, MethodResponseSchema } from "./asset-detail.ts";

const ModelSchemaResponseSchema: z.ZodType<ModelSchema> = z.object({
  name: z.string().min(1),
  description: z.string().nullable(),
  parameters: z.record(
    z.string().min(1),
    z.object({
      type: z.string().min(1),
      default: MemberScalarValueSchema,
      unit: z.string().optional(),
    }),
  ),
  inputs: z
    .record(
      z.string().min(1),
      z.object({
        default: z.number(),
        unit: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional(),
  members: z.record(
    z.string().min(1),
    z.object({
      kind: z.string().min(1),
      dataType: z.string().min(1),
      access: z.string().min(1),
      unit: z.string().nullable(),
      euRange: EuRangeSchema.nullable(),
      default: MemberScalarValueSchema.nullable(),
    }),
  ),
  methods: z.record(z.string().min(1), MethodResponseSchema),
  faults: z.array(z.string().min(1)),
  lifecycle: z
    .object({
      stages: z.array(z.string().min(1)),
      totalHours: z.number().nonnegative(),
    })
    .nullable(),
});

export { ModelSchemaResponseSchema };
