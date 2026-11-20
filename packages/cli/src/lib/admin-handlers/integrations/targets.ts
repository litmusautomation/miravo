import type { IntegrationTarget, IntegrationTargetDeployments } from "@miravo/shared";
import { z } from "zod";
import { errorResponse, jsonResponse } from "../../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../../admin-router.ts";
import { LEClient } from "../../le/le-client.ts";
import { formatThrownError } from "../../le/le-concurrency.ts";
import { assertSupportedTargetIntegration, testLeConnection } from "../../le/le-connection-test.ts";
import { LEDeviceHub } from "../../le/le-devicehub.ts";
import { deployedOnTarget } from "../../le/le-markers.ts";
import type { LETarget } from "../../le/le-targets.ts";
import {
  addTarget,
  DEFAULT_INTEGRATION_ID,
  getTarget,
  loadTargets,
  removeTarget,
  updateTarget,
} from "../../le/le-targets.ts";
import { resolveMiravoId } from "../../miravo-id.ts";
import { validationError } from "../integrations/shared.ts";

const CreateTargetSchema = z.object({
  integrationId: z.string().min(1).default(DEFAULT_INTEGRATION_ID),
  label: z.string().min(1),
  hostname: z.string().min(1),
  apiToken: z.string().min(1),
  sourceHostname: z.string().min(1),
});

const UpdateTargetSchema = z.object({
  integrationId: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  hostname: z.string().min(1).optional(),
  apiToken: z.string().min(1).optional(),
  sourceHostname: z.string().min(1).optional(),
});

const TestLeConnectionSchema = z
  .object({
    targetId: z.string().min(1).optional(),
    hostname: z.string().min(1),
    apiToken: z.string().optional(),
    sourceHostname: z.string().min(1),
  })
  .superRefine((data, ctx) => {
    if (!data.targetId && !data.apiToken) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "apiToken is required when targetId is omitted.",
        path: ["apiToken"],
      });
    }
  });

function toPublicTarget(target: LETarget): IntegrationTarget {
  return {
    id: target.id,
    integrationId: target.integrationId,
    label: target.label,
    hostname: target.hostname,
    apiTokenSet: target.apiToken.length > 0,
    sourceHostname: target.sourceHostname,
    ...(target.exposedPorts ? { exposedPorts: target.exposedPorts } : {}),
    ...(target.lastUsedAt !== undefined ? { lastUsedAt: target.lastUsedAt } : {}),
  };
}

async function handleTestLeConnection(body: unknown): Promise<Response> {
  const parsed = TestLeConnectionSchema.safeParse(body);
  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const { targetId, hostname, apiToken, sourceHostname } = parsed.data;
  try {
    let resolvedToken: string;
    if (targetId) {
      const target = await getTarget(targetId);
      if (!target) {
        return errorResponse("NOT_FOUND", "Target not found.");
      }
      assertSupportedTargetIntegration(target);
      resolvedToken = apiToken || target.apiToken;
    } else {
      resolvedToken = apiToken ?? "";
    }
    return jsonResponse(
      await testLeConnection({ hostname, apiToken: resolvedToken, sourceHostname }),
      200,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ connected: false as const, error: message }, 200);
  }
}

async function handleIntegrationTargetList() {
  const targets = await loadTargets();
  return {
    targets: targets.map(toPublicTarget),
  };
}

async function handleIntegrationTargetCreate(input: RouteInput): Promise<Response> {
  const created = await addTarget(input.body as z.infer<typeof CreateTargetSchema>);
  return jsonResponse(toPublicTarget(created), 201);
}

async function handleIntegrationConnectionTest(input: RouteInput): Promise<Response> {
  return handleTestLeConnection(input.body);
}

async function handleIntegrationTargetDetail(input: RouteInput) {
  const { id } = input.params as { readonly id: string };
  const target = await getTarget(id);
  if (!target) {
    return errorResponse("NOT_FOUND", "Target not found.");
  }
  return toPublicTarget(target);
}

async function handleIntegrationTargetDeployments(
  input: RouteInput,
  ctx: Pick<AdminRouteContext, "request">,
): Promise<IntegrationTargetDeployments | Response> {
  const { id } = input.params as { readonly id: string };
  const target = await getTarget(id);
  if (!target) {
    return errorResponse("NOT_FOUND", "Target not found.");
  }
  const hub = new LEDeviceHub(
    new LEClient({ hostname: target.hostname, apiToken: target.apiToken }),
  );
  try {
    const devices = await hub.listDevices({ signal: ctx.request.signal });
    return { targetId: target.id, ...deployedOnTarget(devices, await resolveMiravoId()) };
  } catch (err) {
    return errorResponse(
      "INTERNAL_ERROR",
      `Could not read the devices on "${target.label}".`,
      `Check that ${target.hostname} is reachable and its API token is valid. ${formatThrownError(err)}`,
    );
  }
}

async function handleIntegrationTargetUpdate(input: RouteInput) {
  const { id } = input.params as { readonly id: string };
  const updated = await updateTarget(id, input.body as z.infer<typeof UpdateTargetSchema>);
  if (!updated) {
    return errorResponse("NOT_FOUND", "Target not found.");
  }
  return toPublicTarget(updated);
}

async function handleIntegrationTargetDelete(input: RouteInput) {
  const { id } = input.params as { readonly id: string };
  const removed = await removeTarget(id);
  if (!removed) {
    return errorResponse("NOT_FOUND", "Target not found.");
  }
  return { message: "Deleted." };
}

export {
  handleIntegrationConnectionTest,
  handleIntegrationTargetCreate,
  handleIntegrationTargetDelete,
  handleIntegrationTargetDeployments,
  handleIntegrationTargetDetail,
  handleIntegrationTargetList,
  handleIntegrationTargetUpdate,
};
