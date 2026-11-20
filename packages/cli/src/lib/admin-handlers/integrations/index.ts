import {
  cancelOperation,
  handleApplyStream,
  handleCleanupStream,
} from "../../admin-integration-stream.ts";
import { errorResponse } from "../../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../../admin-router.ts";
import { handleApply, handlePlan, resolveApplyContext } from "../integrations/apply.ts";
import {
  DEFAULT_CLEANUP_SCOPE,
  handleIntegrationCleanupPlanRoute,
  handleIntegrationCleanupRoute,
  resolveCleanupContext,
} from "../integrations/cleanup.ts";
import { handleIntegrationOperations } from "../integrations/operations.ts";
import { DEFAULT_APPLY_SCOPE, getConfiguredCatalog } from "../integrations/shared.ts";
import {
  handleIntegrationConnectionTest,
  handleIntegrationTargetCreate,
  handleIntegrationTargetDelete,
  handleIntegrationTargetDeployments,
  handleIntegrationTargetDetail,
  handleIntegrationTargetList,
  handleIntegrationTargetUpdate,
} from "../integrations/targets.ts";

async function handleIntegrationPlanRoute(
  input: RouteInput,
  ctx: AdminRouteContext,
): Promise<Response> {
  const catalog = getConfiguredCatalog(ctx);
  if (catalog instanceof Response) {
    return catalog;
  }
  return handlePlan(input.body, catalog, ctx.engine, ctx.factoryName);
}

async function handleIntegrationApplyRoute(
  input: RouteInput,
  ctx: AdminRouteContext,
): Promise<Response> {
  const catalog = getConfiguredCatalog(ctx);
  if (catalog instanceof Response) {
    return catalog;
  }
  return handleApply(
    input.body,
    catalog,
    ctx.eventLog,
    ctx.engine,
    ctx.request.signal,
    ctx.factoryName,
  );
}

function handleIntegrationCancelOperation(input: RouteInput) {
  const { operationId } = input.params as { readonly operationId: string };
  const cancelled = cancelOperation(operationId);
  if (!cancelled) {
    return errorResponse("NOT_FOUND", "Operation not found or already complete.");
  }
  return { cancelled: true };
}

function handleIntegrationApplyStreamRoute(input: RouteInput, ctx: AdminRouteContext): Response {
  const catalog = getConfiguredCatalog(ctx);
  if (catalog instanceof Response) {
    return catalog;
  }
  return handleApplyStream(input.body, catalog, ctx.eventLog, ctx.engine, ctx.factoryName);
}

function handleIntegrationCleanupStreamRoute(input: RouteInput, ctx: AdminRouteContext): Response {
  return handleCleanupStream(input.body, ctx.engine, ctx.eventLog, ctx.factoryName);
}

export {
  DEFAULT_APPLY_SCOPE,
  DEFAULT_CLEANUP_SCOPE,
  handleIntegrationApplyRoute,
  handleIntegrationApplyStreamRoute,
  handleIntegrationCancelOperation,
  handleIntegrationCleanupPlanRoute,
  handleIntegrationCleanupRoute,
  handleIntegrationCleanupStreamRoute,
  handleIntegrationConnectionTest,
  handleIntegrationOperations,
  handleIntegrationPlanRoute,
  handleIntegrationTargetCreate,
  handleIntegrationTargetDelete,
  handleIntegrationTargetDeployments,
  handleIntegrationTargetDetail,
  handleIntegrationTargetList,
  handleIntegrationTargetUpdate,
  resolveApplyContext,
  resolveCleanupContext,
};
