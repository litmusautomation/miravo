import type { ContentCatalog } from "@miravo/core";
import { MiravoError } from "@miravo/shared";
import type { z } from "zod";
import { errorResponse } from "../../admin-responses.ts";
import type { AdminRouteContext } from "../../admin-router.ts";
import { isRetryableLEError, LEClient } from "../../le/le-client.ts";
import { checkLeConnectivity } from "../../le/le-connection-test.ts";
import { LEDeviceHub } from "../../le/le-devicehub.ts";
import { LEDigitalTwins } from "../../le/le-digital-twins.ts";
import type { ApplyScope } from "../../le/le-plan.ts";
import { DEFAULT_INTEGRATION_ID, getTarget, type LETarget } from "../../le/le-targets.ts";
import { createCatalog } from "../../template-locator.ts";

const DEFAULT_APPLY_SCOPE: ApplyScope[] = ["devices", "models", "assets"];
const DEFAULT_CLEANUP_SCOPE: ApplyScope[] = ["assets", "models", "devices"];

function getConfiguredCatalog(ctx: AdminRouteContext): ContentCatalog | Response {
  const catalog = ctx.getContentCatalog?.();
  if (catalog) {
    return catalog;
  }
  try {
    return createCatalog();
  } catch (error) {
    if (error instanceof MiravoError) {
      return errorResponse("INTERNAL_ERROR", error.message, error.fix);
    }
    return errorResponse(
      "INTERNAL_ERROR",
      "Content catalog not configured.",
      error instanceof Error ? error.message : "Start Miravo with a resolved content catalog.",
    );
  }
}

function validationError(error: z.ZodError): Response {
  return errorResponse(
    "INVALID_REQUEST",
    "Invalid request body.",
    error.issues.map((issue) => issue.message).join("; "),
  );
}

interface ResolvedTargetContext {
  readonly target: LETarget;
  readonly hub: LEDeviceHub;
  readonly dt: LEDigitalTwins;
}

async function resolveManagedTargetContext(
  targetId: string,
  action: "apply" | "cleanup",
  scope: readonly ApplyScope[],
  options: { readonly signal?: AbortSignal | undefined } = {},
): Promise<ResolvedTargetContext | Response> {
  throwIfOperationAborted(options.signal);
  const target = await getTarget(targetId);
  throwIfOperationAborted(options.signal);
  if (!target) {
    return errorResponse("NOT_FOUND", "Target not found.");
  }
  if (target.integrationId !== DEFAULT_INTEGRATION_ID) {
    return errorResponse(
      "INVALID_REQUEST",
      `Target "${target.label}" uses unsupported integration "${target.integrationId}".`,
      `Only "${DEFAULT_INTEGRATION_ID}" is currently supported for ${action}.`,
    );
  }

  const client = new LEClient({ hostname: target.hostname, apiToken: target.apiToken });
  const hub = new LEDeviceHub(client);
  const dt = new LEDigitalTwins(client);
  await checkLeConnectivity(client, hub, scope, { signal: options.signal });

  return { target, hub, dt };
}

function throwIfOperationAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error("Operation cancelled.");
  error.name = "AbortError";
  throw error;
}

export {
  DEFAULT_APPLY_SCOPE,
  DEFAULT_CLEANUP_SCOPE,
  getConfiguredCatalog,
  isRetryableLEError as isRetryableIntegrationError,
  resolveManagedTargetContext,
  validationError,
};
