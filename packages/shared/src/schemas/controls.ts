import { z } from "zod";
import { FaultSchema } from "./asset-model.ts";
import { MemberDataTypeSchema } from "./binding-schemas.ts";
import { MethodArgumentSchema, MethodRuntimeSchema } from "./method-schemas.ts";

export const MemberScalarValueSchema = z.union([z.number(), z.string(), z.boolean()]);

/** Authoritative values and limits, shared by asset detail and runtime snapshots. */
export const AssetParametersSchema = z.record(
  z.string().min(1),
  z.object({
    value: MemberScalarValueSchema,
    type: z.string().min(1),
    unit: z.string().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    settable: z.boolean(),
  }),
);

/** Describes possible operations, not the caller's authority to execute them. */
export const AssetControlsSchema = z.object({
  members: z.array(
    z.object({
      name: z.string().min(1),
      dataType: MemberDataTypeSchema,
      unit: z.string().optional(),
      range: z.tuple([z.number(), z.number()]).optional(),
      enum: z.array(z.string()).optional(),
    }),
  ),
  methods: z.array(
    z.object({
      name: z.string().min(1),
      arguments: z.record(z.string(), MethodArgumentSchema),
      runtime: MethodRuntimeSchema,
    }),
  ),
  faults: z.array(
    z.object({
      name: z.string().min(1),
      productionEffect: FaultSchema.shape.production_effect,
      effects: FaultSchema.shape.effects,
    }),
  ),
});

export type AssetParameters = z.infer<typeof AssetParametersSchema>;
export type AssetControls = z.infer<typeof AssetControlsSchema>;
