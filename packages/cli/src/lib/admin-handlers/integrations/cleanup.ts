import type { EventLog } from "@miravo/core";
import type { IntegrationCleanupRequest } from "@miravo/shared";
import { IntegrationCleanupRequestSchema } from "@miravo/shared/admin";
import { errorResponse, jsonResponse } from "../../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../../admin-router.ts";
import { createAbortError, isOperationAbort, throwIfOperationAborted } from "../../le/le-abort.ts";
import type { ResourceProgress } from "../../le/le-apply.ts";
import { buildCleanupPlan, executeCleanup } from "../../le/le-cleanup.ts";
import { formatThrownError } from "../../le/le-concurrency.ts";
import type { LEDeviceHub } from "../../le/le-devicehub.ts";
import type { LEDigitalTwins } from "../../le/le-digital-twins.ts";
import {
  appendIntegrationOperation,
  createIntegrationOperationTracker,
} from "../../le/le-integration-operations.ts";
import { STANDALONE_TEMPLATE_ID } from "../../le/le-markers.ts";
import type { ApplyScope } from "../../le/le-plan.ts";
import type { LETarget } from "../../le/le-targets.ts";
import { resolveMiravoId } from "../../miravo-id.ts";
import type { RunningFactoryEngine } from "../integrations/running-subject.ts";
import { resolveFactoryName } from "../integrations/running-subject.ts";
import {
  DEFAULT_CLEANUP_SCOPE,
  isRetryableIntegrationError,
  resolveManagedTargetContext,
  validationError,
} from "../integrations/shared.ts";

interface CleanupContext {
  readonly req: IntegrationCleanupRequest;
  readonly target: LETarget;
  readonly hub: LEDeviceHub;
  readonly dt: LEDigitalTwins;
  readonly miravoId: string;
  readonly factoryName: string;
  readonly templateId: string;
  readonly subjectId: string;
  readonly assetId?: string | undefined;
  readonly scope: ApplyScope[];
}

type CleanupActivityLog = Parameters<NonNullable<EventLog>["pushExternal"]>[0];

function pushCleanupCompletionLog(
  eventLog: EventLog | undefined,
  logs: readonly CleanupActivityLog[],
  ctx: CleanupContext,
  operationId: string,
  deleted: number,
  failed: number,
  duration: number,
): void {
  for (const log of logs) {
    eventLog?.pushExternal(log);
  }
  eventLog?.pushExternal({
    type: "integration:operation",
    operationType: "cleanup",
    operationId,
    templateId: ctx.subjectId,
    targetLabel: ctx.target.label,
    hostname: ctx.target.hostname,
    applied: deleted,
    failed,
    duration,
  });
}

async function finalizeCleanupTracker(
  tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined,
  input: {
    readonly successCount: number;
    readonly failedCount: number;
    readonly completedAt: number;
    readonly error?: string;
  },
): Promise<void> {
  if (!tracker) return;
  await appendIntegrationOperation(tracker.finalize(input)).catch(() => {});
}

async function resolveCleanupContext(
  body: unknown,
  engine: Pick<RunningFactoryEngine, "getState">,
  options: {
    readonly signal?: AbortSignal | undefined;
    readonly factoryName?: string | undefined;
  } = {},
): Promise<CleanupContext | Response> {
  const parsed = IntegrationCleanupRequestSchema.safeParse(body);
  if (!parsed.success) {
    return validationError(parsed.error);
  }
  const req = parsed.data;
  const targetContext = await resolveManagedTargetContext(
    req.targetId,
    "cleanup",
    req.scope ?? DEFAULT_CLEANUP_SCOPE,
    {
      signal: options.signal,
    },
  );
  if (targetContext instanceof Response) {
    return targetContext;
  }
  const { target, hub, dt } = targetContext;
  const factoryName = resolveFactoryName(engine, options.factoryName);
  const miravoId = await resolveMiravoId();

  return {
    req,
    target,
    hub,
    dt,
    miravoId,
    factoryName,
    templateId: req.templateId ?? STANDALONE_TEMPLATE_ID,
    subjectId: req.templateId ?? req.assetId ?? "",
    assetId: req.assetId,
    scope: [...(req.scope ?? DEFAULT_CLEANUP_SCOPE)],
  };
}

function cleanupScopeOptions(ctx: CleanupContext) {
  return {
    miravoId: ctx.miravoId,
    allInstances: ctx.req.instances === "all",
    templateId: ctx.templateId,
    assetId: ctx.assetId,
    allManaged: false,
    filters: {},
  };
}

async function handleCleanupPlan(
  body: unknown,
  engine: Pick<RunningFactoryEngine, "getState">,
  factoryName?: string | undefined,
): Promise<Response> {
  try {
    const ctx = await resolveCleanupContext(body, engine, { factoryName });
    if (ctx instanceof Response) {
      return ctx;
    }
    const { plan } = await buildCleanupPlan(ctx.hub, ctx.dt, {
      ...cleanupScopeOptions(ctx),
      targetHost: ctx.target.hostname,
      scope: ctx.scope,
      dryRun: true,
    });
    return jsonResponse({ plan }, 200);
  } catch (err) {
    return errorResponse("INTERNAL_ERROR", "Cleanup plan failed.", formatThrownError(err));
  }
}

async function handleCleanup(
  body: unknown,
  engine: Pick<RunningFactoryEngine, "getState">,
  eventLog?: EventLog | undefined,
  signal?: AbortSignal | undefined,
  factoryName?: string | undefined,
): Promise<Response> {
  let tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined;
  let cumulativeDeleted = 0;
  let cumulativeFailed = 0;
  const cumulativeLogs: CleanupActivityLog[] = [];
  try {
    const ctx = await resolveCleanupContext(body, engine, { signal, factoryName });
    if (ctx instanceof Response) {
      return ctx;
    }
    throwIfOperationAborted(signal);

    const operationId = crypto.randomUUID();
    const startTime = performance.now();
    const startedAt = Date.now();
    let attempt = 0;
    tracker = createIntegrationOperationTracker({
      operationId,
      operationType: "cleanup",
      factoryName: ctx.factoryName,
      ...(ctx.assetId !== undefined ? { assetId: ctx.assetId } : { templateId: ctx.templateId }),
      targetId: ctx.req.targetId,
      targetLabel: ctx.target.label,
      hostname: ctx.target.hostname,
      scope: ctx.scope,
      instances: ctx.req.instances ?? "this",
      startedAt,
    });

    while (attempt < 3) {
      attempt++;

      const cleanupOpts = {
        ...cleanupScopeOptions(ctx),
        targetHost: ctx.target.hostname,
        scope: ctx.scope,
        dryRun: false,
        signal,
        onResourceComplete: (progress: ResourceProgress) => {
          tracker?.onResourceComplete(progress);
          cumulativeLogs.push({
            type: "integration:resource",
            operationId,
            operationType: "cleanup",
            templateId: ctx.subjectId,
            targetLabel: ctx.target.label,
            hostname: ctx.target.hostname,
            phase: progress.phase,
            resourceType: progress.resourceType,
            resourceName: progress.name,
            action: progress.action,
            status: progress.status,
            ...(progress.error ? { error: progress.error } : {}),
          });
        },
      };

      try {
        const planResult = await buildCleanupPlan(ctx.hub, ctx.dt, cleanupOpts);
        throwIfOperationAborted(signal);
        if (planResult.plan.entries.length === 0) {
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();
          const deleted = 0;
          const failed = 0;
          pushCleanupCompletionLog(
            eventLog,
            cumulativeLogs,
            ctx,
            operationId,
            deleted,
            failed,
            duration,
          );
          await finalizeCleanupTracker(tracker, {
            successCount: deleted,
            failedCount: failed,
            completedAt,
          });
          return jsonResponse({ plan: planResult.plan, deleted: 0, failed: 0 }, 200);
        }

        const result = await executeCleanup(ctx.hub, ctx.dt, planResult, cleanupOpts);
        cumulativeDeleted += result.deleted;
        cumulativeFailed += result.failed;

        const duration = Math.round(performance.now() - startTime);
        const completedAt = Date.now();
        pushCleanupCompletionLog(
          eventLog,
          cumulativeLogs,
          ctx,
          operationId,
          cumulativeDeleted,
          cumulativeFailed,
          duration,
        );
        await finalizeCleanupTracker(tracker, {
          successCount: cumulativeDeleted,
          failedCount: cumulativeFailed,
          completedAt,
          ...(result.error ? { error: result.error } : {}),
        });
        return jsonResponse(
          { ...result, deleted: cumulativeDeleted, failed: cumulativeFailed },
          cumulativeFailed > 0 ? 207 : 200,
        );
      } catch (err) {
        if (isOperationAbort(err, signal)) throw err;
        if (attempt < 3 && isRetryableIntegrationError(err)) {
          await sleepWithAbort(3000, signal);
          continue;
        }
        for (const log of cumulativeLogs) {
          eventLog?.pushExternal(log);
        }
        throw err;
      }
    }

    throw new Error("Unreachable");
  } catch (err) {
    const message = formatThrownError(err);
    await finalizeCleanupTracker(tracker, {
      successCount: cumulativeDeleted,
      failedCount: cumulativeFailed || 1,
      completedAt: Date.now(),
      error: message,
    });
    if (isOperationAbort(err, signal)) {
      return errorResponse("INVALID_REQUEST", "Cleanup cancelled.", message, undefined, 499);
    }
    return errorResponse("INTERNAL_ERROR", "Cleanup failed.", message);
  }
}

function sleepWithAbort(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return Bun.sleep(ms);
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      reject(createAbortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
  });
}

async function handleIntegrationCleanupPlanRoute(
  input: RouteInput,
  ctx: AdminRouteContext,
): Promise<Response> {
  return handleCleanupPlan(input.body, ctx.engine, ctx.factoryName);
}

async function handleIntegrationCleanupRoute(
  input: RouteInput,
  ctx: AdminRouteContext,
): Promise<Response> {
  return handleCleanup(input.body, ctx.engine, ctx.eventLog, ctx.request.signal, ctx.factoryName);
}

export {
  cleanupScopeOptions,
  DEFAULT_CLEANUP_SCOPE,
  handleIntegrationCleanupPlanRoute,
  handleIntegrationCleanupRoute,
  resolveCleanupContext,
};
