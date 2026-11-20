import { resolve } from "node:path";
import { createOpenAPI } from "fumadocs-openapi/server";
import type { OpenAPIPageProps_Preloaded } from "fumadocs-openapi/ui";

const adminOpenApiSpecPath = resolve(process.cwd(), "../../docs/api/openapi.json");
const adminOpenApiDocumentId = "admin-api";
const httpMethods = ["get", "put", "post", "delete", "patch", "options", "head", "trace"] as const;

const openapi = createOpenAPI({
  input: {
    [adminOpenApiDocumentId]: adminOpenApiSpecPath,
  },
});

export async function getAdminApiPageProps(): Promise<OpenAPIPageProps_Preloaded> {
  const { bundled } = await openapi.getSchema(adminOpenApiDocumentId);
  const operations = Object.entries(bundled.paths ?? {}).flatMap(([path, pathItem]) =>
    httpMethods.flatMap((method) => (pathItem?.[method] ? [{ path, method }] : [])),
  );
  const webhooks = Object.entries(bundled.webhooks ?? {}).flatMap(([name, pathItem]) =>
    httpMethods.flatMap((method) =>
      pathItem && !("$ref" in pathItem) && pathItem[method] ? [{ name, method }] : [],
    ),
  );

  return {
    document: adminOpenApiDocumentId,
    operations,
    preloaded: { docs: { [adminOpenApiDocumentId]: bundled } },
    showDescription: true,
    showTitle: true,
    webhooks,
  };
}
