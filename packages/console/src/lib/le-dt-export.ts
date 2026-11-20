import type { IntegrationExposedPorts, ProtocolName } from "@miravo/shared";
import { AdminRoutes, fetchBlob, fetchJSON } from "@/lib/api";

export const DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME = "172.17.0.1";

export async function fetchLeDtJson(modelName: string): Promise<string> {
  const data = await fetchJSON(
    `/catalog/models/${encodeURIComponent(modelName)}/le-dt.json`,
    AdminRoutes.catalogModelLeDt,
  );
  return JSON.stringify(data, null, 2);
}

interface LeExportOptions {
  readonly host: string;
  readonly protocol?: ProtocolName;
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
}

export async function fetchLeTemplateJson(
  templateId: string,
  opts: LeExportOptions = { host: DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME },
): Promise<Blob> {
  const querySchema = AdminRoutes.catalogTemplateLeTemplateJson.query;
  if (!querySchema) {
    throw new Error(
      `Missing query schema for ${AdminRoutes.catalogTemplateLeTemplateJson.method} ${AdminRoutes.catalogTemplateLeTemplateJson.path}`,
    );
  }
  const parsedQuery = querySchema.safeParse({
    host: opts.host,
    protocol: opts.protocol,
    modbusPort: opts.exposedPorts?.modbus,
    opcuaPort: opts.exposedPorts?.opcua,
    mqttPort: opts.exposedPorts?.mqtt,
  });
  if (!parsedQuery.success) {
    throw new Error(
      `Invalid request for ${AdminRoutes.catalogTemplateLeTemplateJson.method} ${AdminRoutes.catalogTemplateLeTemplateJson.path}: ${parsedQuery.error.message}`,
    );
  }
  return fetchBlob(
    buildLeTemplateJsonPath(templateId, parsedQuery.data),
    AdminRoutes.catalogTemplateLeTemplateJson,
  );
}

function buildLeTemplateJsonPath(templateId: string, query: Record<string, unknown>): string {
  return `/catalog/templates/${encodeURIComponent(templateId)}/le-template.json${leExportQs(query)}`;
}

function leExportQs(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return params.size > 0 ? `?${params.toString()}` : "";
}

export { buildLeTemplateJsonPath };
