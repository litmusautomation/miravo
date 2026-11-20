import { z } from "zod";
import { ProtocolNameSchema } from "../../schemas/template.ts";
import type {
  CatalogTemplate,
  CatalogTemplateArea,
  CatalogTemplateAssetAssignment,
  CatalogTemplateDetail,
  CatalogTemplateLine,
} from "../../types.ts";

const CatalogTemplateAssetAssignmentSchema: z.ZodType<CatalogTemplateAssetAssignment> = z.object({
  model: z.string().min(1),
  count: z.number().int().nonnegative(),
  variation: z.number().nonnegative(),
  parameters: z.record(z.string().min(1), z.number()).optional(),
  protocol_scope: z.array(ProtocolNameSchema).optional(),
});

const CatalogTemplateLineSchema: z.ZodType<CatalogTemplateLine> = z.object({
  name: z.string().min(1),
  assets: z.array(CatalogTemplateAssetAssignmentSchema),
  protocol_scope: z.array(ProtocolNameSchema).optional(),
});

const CatalogTemplateAreaSchema: z.ZodType<CatalogTemplateArea> = z.object({
  name: z.string().min(1),
  lines: z.array(CatalogTemplateLineSchema),
  protocol_scope: z.array(ProtocolNameSchema).optional(),
});

const CatalogTemplateBaseSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().nullable(),
  category: z.string().min(1),
  models: z.array(z.string().min(1)),
  assetCount: z.number().int().nonnegative(),
  memberCount: z.number().int().nonnegative(),
  source: z.string().min(1),
});

const CatalogTemplateSchema: z.ZodType<CatalogTemplate> = CatalogTemplateBaseSchema;

const CatalogTemplateDetailSchema: z.ZodType<CatalogTemplateDetail> =
  CatalogTemplateBaseSchema.extend({
    topology: z.array(CatalogTemplateAreaSchema),
    namespace: z
      .object({
        enterprise: z.string().min(1).optional(),
        site: z.string().min(1).optional(),
        prefix: z.string().min(1).optional(),
      })
      .optional(),
    settings: z
      .object({
        tickIntervalMs: z.number().int().positive().optional(),
        timeMultiplier: z.number().positive().optional(),
        limits: z
          .object({
            maxMembersPerModel: z.number().int().positive().optional(),
            maxAssetCount: z.number().int().positive().optional(),
          })
          .optional(),
      })
      .optional(),
  });

export {
  CatalogTemplateAreaSchema,
  CatalogTemplateAssetAssignmentSchema,
  CatalogTemplateDetailSchema,
  CatalogTemplateLineSchema,
  CatalogTemplateSchema,
};
