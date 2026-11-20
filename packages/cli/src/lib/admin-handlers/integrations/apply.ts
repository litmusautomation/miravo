import type { ContentCatalog, EventLog } from "@miravo/core";
import type {
  AvailableAdapter,
  IntegrationApplyRequest,
  IntegrationExposedPorts,
  Manifest,
  ProtocolName,
} from "@miravo/shared";
import { isValidPort, MiravoError, ProtocolNameSchema } from "@miravo/shared";
import { IntegrationApplyRequestSchema } from "@miravo/shared/admin";
import { errorResponse, jsonResponse } from "../../admin-responses.ts";
import { createAbortError, isOperationAbort, throwIfOperationAborted } from "../../le/le-abort.ts";
import type { ApplyDesiredState, ResourceProgress } from "../../le/le-apply.ts";
import { buildApplyPlan, executePlan } from "../../le/le-apply.ts";
import { formatThrownError } from "../../le/le-concurrency.ts";
import type { LEDeviceHub } from "../../le/le-devicehub.ts";
import type { LEDigitalTwins } from "../../le/le-digital-twins.ts";
import {
  appendIntegrationOperation,
  createIntegrationOperationTracker,
} from "../../le/le-integration-operations.ts";
import { STANDALONE_TEMPLATE_ID } from "../../le/le-markers.ts";
import type { ProtocolPortDecision } from "../../le/le-static-planner.ts";
import { buildDesiredStateFromTemplate } from "../../le/le-static-planner.ts";
import type { LETarget } from "../../le/le-targets.ts";
import { touchTarget } from "../../le/le-targets.ts";
import { resolveMiravoId } from "../../miravo-id.ts";
import { buildDesiredStateFromModel } from "../integrations/apply-model.ts";
import type { RunningFactoryEngine } from "../integrations/running-subject.ts";
import {
  findRunningStandaloneAsset,
  findRunningTemplate,
  resolveFactoryName,
} from "../integrations/running-subject.ts";
import {
  DEFAULT_APPLY_SCOPE,
  isRetryableIntegrationError,
  resolveManagedTargetContext,
  validationError,
} from "../integrations/shared.ts";

interface AvailableAdaptersProvider extends RunningFactoryEngine {
  getAvailableAdapters(): readonly AvailableAdapter[];
  getManifest?(): Manifest;
}

function buildLivePortsFromAdapters(
  engine: AvailableAdaptersProvider | undefined,
): Partial<Record<ProtocolName, number>> | undefined {
  if (!engine) return undefined;
  const live: Partial<Record<ProtocolName, number>> = {};
  for (const adapter of engine.getAvailableAdapters()) {
    if (!adapter.enabled) continue;
    const parsedName = ProtocolNameSchema.safeParse(adapter.name);
    if (!parsedName.success) continue;
    const protocol = parsedName.data;
    if (protocol === "mqtt" && adapter.config["embedded"] === false) continue;
    const boundPort = isValidPort(adapter.boundPort) ? adapter.boundPort : undefined;
    const configPort = isValidPort(adapter.config["port"]) ? adapter.config["port"] : undefined;
    const port = boundPort ?? configPort;
    if (port === undefined) continue;
    live[protocol] = port;
  }
  return Object.keys(live).length > 0 ? live : undefined;
}

type ApplyRequest = IntegrationApplyRequest;
type ApplyActivityLog = Parameters<NonNullable<EventLog>["pushExternal"]>[0];

function subjectFields(req: ApplyRequest): { templateId: string } | { assetId: string } {
  return req.templateId !== undefined
    ? { templateId: req.templateId }
    : { assetId: req.assetId ?? "" };
}

function findRunningSubject(engine: AvailableAdaptersProvider, req: ApplyRequest) {
  return req.templateId !== undefined
    ? findRunningTemplate(engine, req.templateId)
    : findRunningStandaloneAsset(engine, req.assetId ?? "");
}

function integrationApplyErrorResponse(action: "Plan" | "Apply", err: unknown): Response {
  if (err instanceof MiravoError) {
    return errorResponse("INVALID_REQUEST", err.message, err.fix);
  }
  return errorResponse("INTERNAL_ERROR", `${action} failed.`, formatThrownError(err));
}

interface ApplyContext {
  readonly target: LETarget;
  readonly hub: LEDeviceHub;
  readonly dt: LEDigitalTwins;
  readonly miravoId: string;
  readonly factoryName: string;
  readonly templateId: string;
  readonly subjectId: string;
  readonly desired: ApplyDesiredState;
  readonly req: ApplyRequest;
  readonly portDecisions: readonly ProtocolPortDecision[];
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
}

async function resolveApplyContext(
  body: unknown,
  catalog: ContentCatalog,
  engine: AvailableAdaptersProvider,
  options: {
    readonly signal?: AbortSignal | undefined;
    readonly factoryName?: string | undefined;
  } = {},
): Promise<ApplyContext | Response> {
  const parsed = IntegrationApplyRequestSchema.safeParse(body);
  if (!parsed.success) return validationError(parsed.error);
  const req = parsed.data;
  const factoryName = resolveFactoryName(engine, options.factoryName);

  const running = findRunningSubject(engine, req);
  if (running instanceof Response) return running;
  if (req.assetId !== undefined && !req.protocol)
    return errorResponse(
      "INVALID_REQUEST",
      "Invalid request body.",
      "Protocol is required when applying a standalone asset.",
    );

  const targetContext = await resolveManagedTargetContext(
    req.targetId,
    "apply",
    req.scope ?? DEFAULT_APPLY_SCOPE,
    {
      signal: options.signal,
    },
  );
  if (targetContext instanceof Response) return targetContext;
  const { target, hub, dt } = targetContext;
  const miravoId = await resolveMiravoId();
  const exposedPorts = req.exposedPorts ?? target.exposedPorts;

  const livePorts = buildLivePortsFromAdapters(engine);
  const liveManifest = engine.getManifest?.();
  const liveManifestWithTags =
    liveManifest && liveManifest.tags.length > 0 ? liveManifest : undefined;

  if ("assetId" in running && req.protocol) {
    const result = await buildDesiredStateFromModel({
      modelName: running.modelName,
      catalog,
      sourceHostname: target.sourceHostname,
      protocol: req.protocol,
      deviceName: running.assetId,
      exposedPorts,
      livePorts,
      liveManifest: liveManifestWithTags,
    });
    throwIfOperationAborted(options.signal);
    return {
      target,
      hub,
      dt,
      miravoId,
      factoryName,
      templateId: STANDALONE_TEMPLATE_ID,
      subjectId: running.assetId,
      desired: result.desired,
      req,
      portDecisions: result.portDecisions,
      exposedPorts,
    };
  }

  if (!("templateId" in running)) throw new Error("Unreachable");
  throwIfOperationAborted(options.signal);
  const staticPlan = await buildDesiredStateFromTemplate({
    templatePath: running.templatePath,
    templateId: running.templateId,
    catalog,
    filters: { assetIds: new Set(running.assetIds) },
    sourceHostname: target.sourceHostname,
    protocol: req.protocol as ProtocolName | undefined,
    exposedPorts,
    livePorts,
    liveManifest: liveManifestWithTags,
  });
  throwIfOperationAborted(options.signal);
  return {
    target,
    hub,
    dt,
    miravoId,
    factoryName,
    templateId: running.templateId,
    subjectId: running.templateId,
    desired: staticPlan.desired,
    req,
    portDecisions: staticPlan.portDecisions,
    exposedPorts,
  };
}

function pushApplyOperationLogs(
  eventLog: EventLog | undefined,
  logs: readonly ApplyActivityLog[],
  ctx: ApplyContext,
  operationId: string,
  applied: number,
  failed: number,
  duration: number,
): void {
  for (const log of logs) eventLog?.pushExternal(log);
  eventLog?.pushExternal({
    type: "integration:operation",
    operationId,
    operationType: "apply",
    templateId: ctx.subjectId,
    targetLabel: ctx.target.label,
    hostname: ctx.target.hostname,
    applied,
    failed,
    duration,
  });
}

async function finalizeApplyTracker(
  tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined,
  input: {
    readonly successCount: number;
    readonly failedCount: number;
    readonly completedAt: number;
    readonly blockedCount?: number;
    readonly error?: string;
  },
): Promise<void> {
  if (!tracker) return;
  await appendIntegrationOperation(tracker.finalize(input)).catch(() => {});
}

async function handlePlan(
  body: unknown,
  catalog: ContentCatalog,
  engine: AvailableAdaptersProvider,
  factoryName?: string | undefined,
): Promise<Response> {
  try {
    const ctx = await resolveApplyContext(body, catalog, engine, { factoryName });
    if (ctx instanceof Response) return ctx;
    const { plan } = await buildApplyPlan(ctx.hub, ctx.dt, ctx.desired, {
      miravoId: ctx.miravoId,
      templateId: ctx.templateId,
      targetHost: ctx.target.hostname,
      sourceHostname: ctx.target.sourceHostname,
      scope: ctx.req.scope ?? DEFAULT_APPLY_SCOPE,
      filters: {},
      ifUnmanaged: ctx.req.ifUnmanaged ?? "fail",
      dryRun: true,
    });
    return jsonResponse({ plan }, 200);
  } catch (err) {
    return integrationApplyErrorResponse("Plan", err);
  }
}

async function handleApply(
  body: unknown,
  catalog: ContentCatalog,
  eventLog: EventLog | undefined,
  engine: AvailableAdaptersProvider,
  signal?: AbortSignal | undefined,
  factoryName?: string | undefined,
): Promise<Response> {
  let tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined;
  let cumulativeApplied = 0;
  let cumulativeFailed = 0;
  const cumulativeLogs: ApplyActivityLog[] = [];
  try {
    const ctx = await resolveApplyContext(body, catalog, engine, { signal, factoryName });
    if (ctx instanceof Response) return ctx;
    throwIfOperationAborted(signal);

    touchTarget(ctx.req.targetId, ctx.req.exposedPorts).catch(() => {});

    const operationId = crypto.randomUUID();
    const startTime = performance.now();
    const startedAt = Date.now();
    const scope = ctx.req.scope ?? DEFAULT_APPLY_SCOPE;
    tracker = createIntegrationOperationTracker({
      operationId,
      operationType: "apply",
      factoryName: ctx.factoryName,
      ...subjectFields(ctx.req),
      targetId: ctx.req.targetId,
      targetLabel: ctx.target.label,
      hostname: ctx.target.hostname,
      scope,
      startedAt,
    });

    for (let attempt = 1; attempt <= 3; attempt++) {
      const applyOpts = {
        miravoId: ctx.miravoId,
        templateId: ctx.templateId,
        targetHost: ctx.target.hostname,
        sourceHostname: ctx.target.sourceHostname,
        scope,
        filters: {},
        ifUnmanaged: ctx.req.ifUnmanaged ?? "fail",
        dryRun: false,
        signal,
        onResourceComplete: (progress: ResourceProgress) => {
          tracker?.onResourceComplete(progress);
          cumulativeLogs.push({
            type: "integration:resource",
            operationId,
            operationType: "apply",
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
        const { plan, snapshot } = await buildApplyPlan(ctx.hub, ctx.dt, ctx.desired, applyOpts);
        throwIfOperationAborted(signal);
        const blockers = plan.entries.filter((entry) => entry.action === "blocked");
        if (blockers.length > 0) {
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();
          const failedCount = cumulativeFailed + blockers.length;
          pushApplyOperationLogs(
            eventLog,
            cumulativeLogs,
            ctx,
            operationId,
            cumulativeApplied,
            failedCount,
            duration,
          );
          await finalizeApplyTracker(tracker, {
            successCount: cumulativeApplied,
            failedCount,
            blockedCount: blockers.length,
            completedAt,
          });
          return jsonResponse(
            {
              plan,
              applied: cumulativeApplied,
              failed: failedCount,
              error: `${blockers.length} blocker(s) found.`,
            },
            409,
          );
        }

        const stillRunning = findRunningSubject(engine, ctx.req);
        if (stillRunning instanceof Response) return stillRunning;

        const result = await executePlan(ctx.hub, ctx.dt, plan, ctx.desired, applyOpts, snapshot);
        cumulativeApplied += result.applied;
        cumulativeFailed += result.failed;

        const duration = Math.round(performance.now() - startTime);
        const completedAt = Date.now();
        pushApplyOperationLogs(
          eventLog,
          cumulativeLogs,
          ctx,
          operationId,
          cumulativeApplied,
          cumulativeFailed,
          duration,
        );
        await finalizeApplyTracker(tracker, {
          successCount: cumulativeApplied,
          failedCount: cumulativeFailed,
          completedAt,
          ...(result.error ? { error: result.error } : {}),
        });
        return jsonResponse(
          { ...result, applied: cumulativeApplied, failed: cumulativeFailed },
          cumulativeFailed > 0 ? 207 : 200,
        );
      } catch (err) {
        if (isOperationAbort(err, signal)) throw err;
        if (attempt < 3 && isRetryableIntegrationError(err)) {
          await sleepWithAbort(3000, signal);
          continue;
        }
        for (const log of cumulativeLogs) eventLog?.pushExternal(log);
        throw err;
      }
    }

    throw new Error("Unreachable");
  } catch (err) {
    const message = formatThrownError(err);
    await finalizeApplyTracker(tracker, {
      successCount: cumulativeApplied,
      failedCount: cumulativeFailed || 1,
      completedAt: Date.now(),
      error: message,
    });
    if (isOperationAbort(err, signal)) {
      return errorResponse("INVALID_REQUEST", "Apply cancelled.", message, undefined, 499);
    }
    return integrationApplyErrorResponse("Apply", err);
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

export { handleApply, handlePlan, resolveApplyContext, subjectFields };
