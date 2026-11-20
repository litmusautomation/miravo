import { z } from "zod";
import type { Manifest, ManifestTag } from "../../types.ts";

const ManifestProtocolSchema = z.object({
  enabled: z.boolean(),
  port: z.number().int().positive().optional(),
});

const ManifestTagSchema: z.ZodType<ManifestTag> = z.object({
  asset: z.string().min(1),
  browsePath: z.string(),
  member: z.string().min(1),
  model: z.string().min(1),
  dataType: z.string().min(1),
  unit: z.string().optional(),
  euRange: z.tuple([z.number(), z.number()]).optional(),
  access: z.string().min(1),
  kind: z.enum(["variable", "property"]),
  protocols: z.record(z.string(), z.record(z.string(), z.unknown())),
});

const ManifestSchema: z.ZodType<Manifest> = z.object({
  template: z.string().min(1).optional(),
  generatedAt: z.string().datetime(),
  protocols: z.record(z.string(), ManifestProtocolSchema),
  tags: z.array(ManifestTagSchema),
  summary: z.object({
    totalTags: z.number().int().nonnegative(),
    totalAssets: z.number().int().nonnegative(),
    enabledProtocols: z.array(z.string().min(1)),
  }),
});

export { ManifestProtocolSchema, ManifestSchema, ManifestTagSchema };
