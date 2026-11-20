import { z } from "zod";
import type { CatalogModel } from "../../types.ts";

const CatalogModelSchema: z.ZodType<CatalogModel> = z.object({
  name: z.string().min(1),
  description: z.string().nullable(),
  memberCount: z.number().int().nonnegative(),
  methodCount: z.number().int().nonnegative(),
  faultCount: z.number().int().nonnegative(),
  hasLifecycle: z.boolean(),
  lifecycleStageCount: z.number().int().nonnegative(),
  source: z.string().min(1),
});

export { CatalogModelSchema };
