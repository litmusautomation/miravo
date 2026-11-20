import type {
  IntegrationPlanEntry,
  IntegrationTargetCreateRequest,
  IntegrationTargetDeployments,
  IntegrationTargetUpdateRequest,
  IntegrationApplyRequest as SharedIntegrationApplyRequest,
  IntegrationCleanupRequest as SharedIntegrationCleanupRequest,
  IntegrationConnectionTestRequest as SharedIntegrationConnectionTestRequest,
  IntegrationConnectionTestResult as SharedIntegrationConnectionTestResult,
  IntegrationOperationActionCounts as SharedIntegrationOperationActionCounts,
  IntegrationOperationRecord as SharedIntegrationOperationRecord,
  IntegrationOperationsPage as SharedIntegrationOperationsPage,
  IntegrationPlan as SharedIntegrationPlan,
  IntegrationPlanResult as SharedIntegrationPlanResult,
  IntegrationStreamAcceptedEvent as SharedIntegrationStreamAcceptedEvent,
  IntegrationStreamCancelledEvent as SharedIntegrationStreamCancelledEvent,
  IntegrationStreamCompleteEvent as SharedIntegrationStreamCompleteEvent,
  IntegrationStreamEvent as SharedIntegrationStreamEvent,
  IntegrationStreamLogEvent as SharedIntegrationStreamLogEvent,
  IntegrationStreamPhaseEvent as SharedIntegrationStreamPhaseEvent,
  IntegrationStreamResourceEvent as SharedIntegrationStreamResourceEvent,
  IntegrationStreamRetryingEvent as SharedIntegrationStreamRetryingEvent,
  IntegrationStreamStartedEvent as SharedIntegrationStreamStartedEvent,
  IntegrationTarget as SharedIntegrationTarget,
} from "@miravo/shared";
import { ApiError, ErrorEnvelopeSchema, IntegrationStreamEventSchema } from "@miravo/shared/admin";
import { AdminRoutes, BASE_URL, redirectToLoginInApp, requestJSON, resolveApiUrl } from "@/lib/api";

export type LETarget = SharedIntegrationTarget;
export type IntegrationApplyRequest = SharedIntegrationApplyRequest;
export type IntegrationCleanupRequest = SharedIntegrationCleanupRequest;
export type TestLeConnectionRequest = SharedIntegrationConnectionTestRequest;
export type TestLeConnectionResult = SharedIntegrationConnectionTestResult;
export type PlanEntry = IntegrationPlanEntry;
export type ApplyPlan = SharedIntegrationPlan;
export type IntegrationOperationActionCounts = SharedIntegrationOperationActionCounts;
export type IntegrationOperationRecord = SharedIntegrationOperationRecord;
export type SSEAcceptedEvent = SharedIntegrationStreamAcceptedEvent;
export type SSEStartedEvent = SharedIntegrationStreamStartedEvent;
export type SSEPhaseEvent = SharedIntegrationStreamPhaseEvent;
export type SSEResourceEvent = SharedIntegrationStreamResourceEvent;
export type SSECompleteEvent = SharedIntegrationStreamCompleteEvent;
export type SSECancelledEvent = SharedIntegrationStreamCancelledEvent;
export type SSERetryingEvent = SharedIntegrationStreamRetryingEvent;
export type SSELogEvent = SharedIntegrationStreamLogEvent;
export type SSEEvent = SharedIntegrationStreamEvent;

interface FetchIntegrationOperationsRequest {
  readonly type?: "apply" | "cleanup" | undefined;
  readonly targetId?: string | undefined;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function fetchTargets(): Promise<readonly LETarget[]> {
  const data = await requestJSON("/integrations/le/targets", AdminRoutes.integrationTargets);
  return data.targets;
}

export function createTarget(target: IntegrationTargetCreateRequest): Promise<LETarget> {
  return requestJSON("/integrations/le/targets", AdminRoutes.integrationTargetCreate, {
    body: target,
  });
}

export function fetchTargetDeployments(id: string): Promise<IntegrationTargetDeployments> {
  return requestJSON(
    `/integrations/le/targets/${id}/deployments`,
    AdminRoutes.integrationTargetDeployments,
  );
}

export function updateTarget(
  id: string,
  update: IntegrationTargetUpdateRequest,
): Promise<LETarget> {
  return requestJSON(`/integrations/le/targets/${id}`, AdminRoutes.integrationTargetById, {
    body: update,
  });
}

export function deleteTarget(id: string): Promise<{ message: string }> {
  return requestJSON(`/integrations/le/targets/${id}`, AdminRoutes.integrationTargetDelete);
}

export function testLeConnection(
  req: TestLeConnectionRequest,
  options?: { readonly signal?: AbortSignal },
): Promise<TestLeConnectionResult> {
  return requestJSON("/integrations/le/targets/test", AdminRoutes.integrationConnectionTest, {
    body: req,
    init: { signal: options?.signal },
  });
}

export function postIntegrationPlan(
  req: IntegrationApplyRequest,
  options?: { readonly signal?: AbortSignal },
): Promise<SharedIntegrationPlanResult> {
  return requestJSON("/integrations/le/plan", AdminRoutes.integrationPlan, {
    body: req,
    init: { signal: options?.signal },
  });
}

export function postIntegrationCleanupPlan(
  req: IntegrationCleanupRequest,
  options?: { readonly signal?: AbortSignal },
): Promise<SharedIntegrationPlanResult> {
  return requestJSON("/integrations/le/cleanup/plan", AdminRoutes.integrationCleanupPlan, {
    body: req,
    init: { signal: options?.signal },
  });
}

export function fetchIntegrationOperations(
  req: FetchIntegrationOperationsRequest = {},
): Promise<SharedIntegrationOperationsPage> {
  const params = new URLSearchParams();
  if (req.type) params.set("type", req.type);
  if (req.targetId) params.set("targetId", req.targetId);
  if (req.templateId) params.set("templateId", req.templateId);
  if (req.assetId) params.set("assetId", req.assetId);
  if (typeof req.limit === "number") params.set("limit", String(req.limit));
  if (typeof req.offset === "number") params.set("offset", String(req.offset));

  const suffix = params.toString();
  return requestJSON(
    suffix ? `/integrations/le/operations?${suffix}` : "/integrations/le/operations",
    AdminRoutes.integrationOperations,
  );
}

const ALL_OPERATIONS_PAGE_SIZE = 500;

export async function fetchAllTargetOperations(
  targetId: string,
): Promise<readonly SharedIntegrationOperationsPage["operations"][number][]> {
  const all: SharedIntegrationOperationsPage["operations"][number][] = [];
  for (let offset = 0; ; offset += ALL_OPERATIONS_PAGE_SIZE) {
    const page = await fetchIntegrationOperations({
      targetId,
      limit: ALL_OPERATIONS_PAGE_SIZE,
      offset,
    });
    all.push(...page.operations);
    if (!page.hasMore || page.operations.length === 0) return all;
  }
}

export type StreamApplyRequest = IntegrationApplyRequest;
export type StreamCleanupRequest = IntegrationCleanupRequest;

export async function cancelIntegrationOperation(operationId: string): Promise<boolean> {
  try {
    await requestJSON(
      `/integrations/le/operations/${operationId}/cancel`,
      AdminRoutes.integrationOperationCancel,
    );
    return true;
  } catch (error) {
    if (ApiError.is(error) && error.status === 404) {
      return false;
    }
    throw error;
  }
}

export function streamIntegrationApply(
  req: StreamApplyRequest,
  onEvent: (event: SSEEvent) => void,
  onError: (error: Error) => void,
): AbortController {
  return streamSSE(
    "/integrations/le/apply/stream",
    AdminRoutes.integrationApplyStream,
    req,
    onEvent,
    onError,
  );
}

export function streamIntegrationCleanup(
  req: StreamCleanupRequest,
  onEvent: (event: SSEEvent) => void,
  onError: (error: Error) => void,
): AbortController {
  return streamSSE(
    "/integrations/le/cleanup/stream",
    AdminRoutes.integrationCleanupStream,
    req,
    onEvent,
    onError,
  );
}

function streamSSE(
  path: string,
  endpoint: typeof AdminRoutes.integrationApplyStream | typeof AdminRoutes.integrationCleanupStream,
  body: unknown,
  onEvent: (event: SSEEvent) => void,
  onError: (error: Error) => void,
): AbortController {
  const controller = new AbortController();

  (async () => {
    try {
      const parsedBody = endpoint.body.safeParse(body);
      if (!parsedBody.success) {
        throw new Error(
          `Invalid request for ${endpoint.method} ${endpoint.path}: ${parsedBody.error.message}`,
        );
      }

      const res = await fetch(resolveApiUrl(BASE_URL, path), {
        method: endpoint.method,
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify(parsedBody.data),
        signal: controller.signal,
      });

      if (res.status === 401 && endpoint.auth === "required") {
        redirectToLoginInApp();
        throw new Error("Session expired");
      }

      if (!res.ok) {
        const fallbackMessage = `HTTP ${res.status}`;
        try {
          const json: unknown = await res.json();
          const parsedError = ErrorEnvelopeSchema.safeParse(json);
          if (parsedError.success) {
            throw new ApiError({
              code: parsedError.data.code,
              status: res.status,
              message: parsedError.data.message,
              hint: parsedError.data.hint,
            });
          }
        } catch (error) {
          if (error instanceof ApiError) {
            throw error;
          }
          // Ignore malformed error bodies and fall through to the generic HTTP error.
        }
        throw new Error(fallbackMessage);
      }

      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      let currentEvent = "";
      let currentData = "";

      let finishedCleanly = false;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.startsWith("event: ")) {
            currentEvent = line.slice(7).trim();
          } else if (line.startsWith("data: ")) {
            currentData = line.slice(6);
          } else if (line === "" && currentEvent && currentData) {
            let shouldCloseReader = false;
            try {
              const data: unknown = JSON.parse(currentData);
              const parsedEvent = IntegrationStreamEventSchema.safeParse({
                event: currentEvent,
                data,
              });
              if (parsedEvent.success) {
                if (
                  parsedEvent.data.event === "complete" ||
                  parsedEvent.data.event === "cancelled" ||
                  parsedEvent.data.event === "error"
                ) {
                  finishedCleanly = true;
                  shouldCloseReader = true;
                }
                onEvent(parsedEvent.data);
              }
            } catch {
              /* skip malformed events */
            }
            currentEvent = "";
            currentData = "";
            if (shouldCloseReader) {
              await reader.cancel();
              return;
            }
          }
        }
      }

      if (!finishedCleanly && !controller.signal.aborted) {
        throw new Error("Connection to server was lost unexpectedly");
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  return controller;
}
