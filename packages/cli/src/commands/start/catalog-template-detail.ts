import type { CatalogTemplate, CatalogTemplateDetail } from "@miravo/shared";
import { MiravoTemplateSchema } from "@miravo/shared";
import { parse as parseYAML } from "yaml";

export async function buildTemplateDetail(
  templatePath: string,
  base: CatalogTemplate,
): Promise<CatalogTemplateDetail> {
  const text = await Bun.file(templatePath).text();
  const raw = MiravoTemplateSchema.parse(parseYAML(text));

  const topology = raw.areas.map((area) => ({
    name: area.name,
    ...(area.protocol_scope ? { protocol_scope: area.protocol_scope } : {}),
    lines: area.lines.map((line) => ({
      name: line.name,
      ...(line.protocol_scope ? { protocol_scope: line.protocol_scope } : {}),
      assets: line.assets.map((assignment) => ({
        model: assignment.model,
        count: assignment.count,
        variation: assignment.variation,
        ...(assignment.parameters ? { parameters: assignment.parameters } : {}),
        ...(assignment.protocol_scope ? { protocol_scope: assignment.protocol_scope } : {}),
      })),
    })),
  }));

  const namespace = raw.namespace
    ? "enterprise" in raw.namespace
      ? { enterprise: raw.namespace.enterprise, site: raw.namespace.site }
      : { prefix: raw.namespace.prefix }
    : undefined;

  return {
    ...base,
    topology,
    ...(namespace ? { namespace } : {}),
    ...(raw.settings
      ? {
          settings: {
            tickIntervalMs: raw.settings.tick_interval_ms,
            timeMultiplier: raw.settings.time_multiplier,
            ...(raw.settings.limits
              ? {
                  limits: {
                    maxMembersPerModel: raw.settings.limits.max_members_per_model,
                    maxAssetCount: raw.settings.limits.max_asset_count,
                  },
                }
              : {}),
          },
        }
      : {}),
  };
}
