import { z } from "zod";
import {
  AssetControlsSchema,
  AssetParametersSchema,
  MemberScalarValueSchema,
} from "../../schemas/controls.ts";
import type { AssetDetail } from "../../types.ts";

const EuRangeSchema = z.tuple([z.number(), z.number()]);

const MethodArgumentResponseSchema = z.object({
  name: z.string().min(1),
  dataType: z.string().min(1),
  description: z.string().nullable(),
});

const MethodResponseSchema = z.object({
  description: z.string().nullable(),
  inputArguments: z.array(MethodArgumentResponseSchema),
  outputArguments: z.array(MethodArgumentResponseSchema),
});

const AssetDetailSchema: z.ZodType<AssetDetail> = z.object({
  id: z.string().min(1),
  assetType: z.string().min(1),
  browsePath: z.array(z.string().min(1)),
  lifecycleStage: z.string().min(1),
  operatingHours: z.number().nonnegative(),
  activeFaults: z.array(z.string().min(1)),
  isQuarantined: z.boolean(),
  parameters: AssetParametersSchema,
  controls: AssetControlsSchema,
  inputs: z.record(
    z.string().min(1),
    z.object({
      value: z.number(),
      default: z.number(),
      unit: z.string().optional(),
      binding: z.object({ asset: z.string().min(1), member: z.string().min(1) }).nullable(),
      sources: z.array(z.object({ asset: z.string().min(1), member: z.string().min(1) })),
    }),
  ),
  members: z.record(
    z.string().min(1),
    z.object({
      value: MemberScalarValueSchema,
      quality: z.enum(["good", "bad", "uncertain"]),
      timestamp: z.number(),
      meta: z.object({
        kind: z.string().min(1),
        dataType: z.string().min(1),
        access: z.string().min(1),
        unit: z.string().nullable(),
        euRange: EuRangeSchema.nullable(),
      }),
    }),
  ),
  methods: z.record(z.string().min(1), MethodResponseSchema),
});

export {
  AssetDetailSchema,
  EuRangeSchema,
  MemberScalarValueSchema,
  MethodArgumentResponseSchema,
  MethodResponseSchema,
};
