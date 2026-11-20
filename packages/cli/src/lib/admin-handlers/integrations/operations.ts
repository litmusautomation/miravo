import type { IntegrationOperationsPage } from "@miravo/shared";
import type { RouteInput } from "../../admin-router.ts";
import { listIntegrationOperations } from "../../le/le-integration-operations.ts";

async function handleIntegrationOperations(input: RouteInput): Promise<IntegrationOperationsPage> {
  const query = input.query as {
    readonly type?: "apply" | "cleanup" | undefined;
    readonly targetId?: string | undefined;
    readonly templateId?: string | undefined;
    readonly assetId?: string | undefined;
    readonly limit?: number | undefined;
    readonly offset?: number | undefined;
  };

  return listIntegrationOperations({
    ...(query.type ? { type: query.type } : {}),
    ...(query.targetId ? { targetId: query.targetId } : {}),
    ...(query.templateId ? { templateId: query.templateId } : {}),
    ...(query.assetId ? { assetId: query.assetId } : {}),
    ...(typeof query.limit === "number" ? { limit: query.limit } : {}),
    ...(typeof query.offset === "number" ? { offset: query.offset } : {}),
  });
}

export { handleIntegrationOperations };
