import type { ModelSchema } from "@miravo/shared";
import { AssetModelSchema } from "@miravo/shared";
import { parse as parseYAML } from "yaml";
import { toModelSchema } from "../../lib/le/le-static-model-schema.ts";

/**
 * Parse a .asset.yaml file and return a ModelSchema.
 * Mirrors the logic in engine-introspection.ts getModelSchema()
 * but operates on the raw parsed YAML instead of runtime objects.
 */
export async function buildModelSchemaFromYaml(modelPath: string): Promise<ModelSchema> {
  const text = await Bun.file(modelPath).text();
  const raw = AssetModelSchema.parse(parseYAML(text));

  return toModelSchema(raw);
}
