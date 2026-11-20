import type { ContentCatalog, EventLog } from "@miravo/core";
import type { AvailableAdapter, IntegrationStreamLogEvent, Manifest } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { colors } from "consola/utils";
import { integrationLog } from "../logger.ts";
import { formatDuration } from "../output.ts";
import { resolveApplyContext, subjectFields } from "./admin-handlers/integrations/apply.ts";
import {
  cleanupScopeOptions,
  resolveCleanupContext,
} from "./admin-handlers/integrations/cleanup.ts";
import type { RunningFactoryEngine } from "./admin-handlers/integrations/running-subject.ts";
import {
  DEFAULT_APPLY_SCOPE,
  DEFAULT_CLEANUP_SCOPE,
  isRetryableIntegrationError,
} from "./admin-handlers/integrations/shared.ts";
import { createAbortError, isOperationAbort, throwIfOperationAborted } from "./le/le-abort.ts";
import type { ResourceProgress } from "./le/le-apply.ts";
import { buildApplyPlan, executePlan } from "./le/le-apply.ts";
import { buildCleanupPlan, executeCleanup } from "./le/le-cleanup.ts";
import { formatThrownError } from "./le/le-concurrency.ts";
import {
  appendIntegrationOperation,
  createIntegrationOperationTracker,
} from "./le/le-integration-operations.ts";
import type { ApplyPlan } from "./le/le-plan.ts";
import { touchTarget } from "./le/le-targets.ts";

const activeOperations = new Map<string, AbortController>();

/** Cancel an in-progress streaming operation. Returns true if found and aborted. */
export function cancelOperation(operationId: string): boolean {
  const ac = activeOperations.get(operationId);
  if (!ac) return false;
  ac.abort();
  return true;
}

function forwardExecutorLog(send: SSESend, msg: string): void {
  const trimmed = msg.trimStart();
  if (!trimmed.startsWith("↻") && !trimmed.startsWith("⚠")) return;
  send("log", { level: "warn", message: trimmed });
}

function formatResponseErrorMessage(body: { message?: string; hint?: string }): string {
  const parts = [body.message, body.hint].filter(
    (part): part is string => typeof part === "string" && part.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(" ") : "Request validation failed.";
}

function formatStreamErrorMessage(err: unknown): string {
  if (err instanceof MiravoError) {
    return formatResponseErrorMessage({ message: err.message, hint: err.fix });
  }
  return err instanceof Error ? err.message : String(err);
}

type SSESend = (event: string, data: unknown) => void;
type SSECancelHandler = () => void;

interface SSELifecycle {
  readonly signal: AbortSignal;
  readonly onCancel: (handler: SSECancelHandler) => void;
}

function createSSEResponse(
  handler: (send: SSESend, lifecycle: SSELifecycle) => Promise<void>,
): Response {
  const streamAbort = new AbortController();
  let cancelHandler: SSECancelHandler | undefined;

  const abortStream = (): void => {
    if (!streamAbort.signal.aborted) streamAbort.abort();
    cancelHandler?.();
  };

  const lifecycle: SSELifecycle = {
    signal: streamAbort.signal,
    onCancel(handler) {
      cancelHandler = handler;
      if (streamAbort.signal.aborted) handler();
    },
  };

  return new Response(
    new ReadableStream(
      {
        cancel() {
          abortStream();
        },
        async start(controller) {
          const encoder = new TextEncoder();
          let closedForBackpressure = false;
          const closeForBackpressure = (): void => {
            if (closedForBackpressure) return;
            closedForBackpressure = true;
            integrationLog.warn("Integration SSE backpressure exceeded; cancelling operation.");
            abortStream();
            try {
              controller.close();
            } catch {}
          };
          const send: SSESend = (event, data) => {
            if (closedForBackpressure) return;
            if (controller.desiredSize !== null && controller.desiredSize <= 0) {
              closeForBackpressure();
              return;
            }
            try {
              controller.enqueue(
                encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
              );
            } catch {}
          };
          try {
            await handler(send, lifecycle);
          } catch (err) {
            const msg = formatStreamErrorMessage(err);
            send("error", { message: msg });
          } finally {
            try {
              controller.close();
            } catch {}
          }
        },
      },
      {
        highWaterMark: 64,
      },
    ),
    {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    },
  );
}

type ApplyStreamEngine = RunningFactoryEngine & {
  getAvailableAdapters(): readonly AvailableAdapter[];
  getManifest?(): Manifest;
};

export function handleApplyStream(
  body: unknown,
  catalog: ContentCatalog,
  eventLog: EventLog | undefined,
  engine: ApplyStreamEngine,
  factoryName?: string | undefined,
): Response {
  return createSSEResponse(async (send, lifecycle) => {
    const operationId = crypto.randomUUID();
    const startTime = performance.now();
    const startedAt = Date.now();
    const ac = new AbortController();
    activeOperations.set(operationId, ac);
    lifecycle.onCancel(() => ac.abort());
    send("accepted", {
      operationId,
      type: "apply",
      ...extractStreamRequestLabels(body),
    });
    let totalAppliedCount = 0;
    let totalFailedCount = 0;
    let currentPlan: ApplyPlan | undefined;
    let tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined;

    try {
      const ctx = await resolveApplyContext(body, catalog, engine, {
        signal: ac.signal,
        factoryName,
      });
      if (ctx instanceof Response) {
        const errorBody = (await ctx.json()) as { message?: string; hint?: string };
        send("error", {
          message: formatResponseErrorMessage(errorBody),
        });
        return;
      }
      throwIfOperationAborted(ac.signal);

      touchTarget(ctx.req.targetId, ctx.req.exposedPorts).catch(() => {});

      for (const decision of ctx.portDecisions) {
        if (decision.source !== "live") continue;
        const templatePart =
          decision.templatePort !== undefined
            ? ` (template declared :${decision.templatePort})`
            : "";
        const message = `Using live engine port for ${decision.protocol}: :${decision.port}${templatePart}`;
        const payload: IntegrationStreamLogEvent = {
          level: "info",
          message,
          protocol: decision.protocol,
          port: decision.port,
          ...(decision.templatePort !== undefined ? { templatePort: decision.templatePort } : {}),
        };
        send("log", payload);
        integrationLog.info(message);
      }

      for (const decision of ctx.portDecisions) {
        const exposedPort = ctx.exposedPorts?.[decision.protocol];
        if (exposedPort === undefined) continue;
        const message = `LE dials exposed port for ${decision.protocol}: :${exposedPort} (Miravo listens on :${decision.port})`;
        send("log", { level: "info", message, protocol: decision.protocol, port: exposedPort });
        integrationLog.info(message);
      }

      const scope = ctx.req.scope ?? DEFAULT_APPLY_SCOPE;

      const maxAttempts = 3;
      let attempt = 0;
      const finalActivityLogs: Parameters<NonNullable<EventLog>["pushExternal"]>[0][] = [];
      const trackerAsset = createIntegrationOperationTracker({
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
      tracker = trackerAsset;

      while (attempt < maxAttempts) {
        attempt++;

        try {
          const planOpts = {
            miravoId: ctx.miravoId,
            templateId: ctx.templateId,
            targetHost: ctx.target.hostname,
            sourceHostname: ctx.target.sourceHostname,
            scope,
            filters: {},
            ifUnmanaged: ctx.req.ifUnmanaged ?? "fail",
            dryRun: false,
            signal: ac.signal,
          };

          const { plan, snapshot } = await buildApplyPlan(ctx.hub, ctx.dt, ctx.desired, planOpts);
          currentPlan = plan;
          throwIfOperationAborted(ac.signal);

          const totalPlanned = plan.entries.length;
          const phaseTotals = computePhaseTotals(plan.entries);

          send("started", {
            operationId,
            type: "apply",
            ...subjectFields(ctx.req),
            targetLabel: ctx.target.label,
            totalPlanned,
            attempt,
            maxAttempts,
          });

          integrationLog.start(
            `apply ${colors.bold(ctx.subjectId)} ${colors.dim("\u2192")} ${colors.cyan(ctx.target.label)} · ${colors.bold(String(totalPlanned))} planned`,
          );

          let currentPhase = "";
          const applyOpts = {
            ...planOpts,
            onProgress: (msg: string) => forwardExecutorLog(send, msg),
            onResourceComplete: (progress: ResourceProgress) => {
              if (progress.status === "success" && progress.action !== "noop") {
                totalAppliedCount++;
              } else if (progress.status === "failed") {
                totalFailedCount++;
              }

              trackerAsset.onResourceComplete(progress);
              if (progress.phase !== currentPhase) {
                currentPhase = progress.phase;
                send("phase", {
                  operationId,
                  phase: currentPhase,
                  total: phaseTotals.get(currentPhase) ?? 0,
                });
              }
              send("resource", {
                operationId,
                phase: progress.phase,
                name: progress.name,
                action: progress.action,
                status: progress.status,
                ...(progress.error ? { error: progress.error } : {}),
                index: progress.index,
                of: progress.of,
              });

              finalActivityLogs.push({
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

          const blockers = plan.entries.filter((e) => e.action === "blocked");
          if (blockers.length > 0) {
            const duration = Math.round(performance.now() - startTime);
            const completedAt = Date.now();
            integrationLog.warn(
              `apply blocked · ${colors.yellow(String(blockers.length))} blocked · ${formatDuration(duration)}`,
            );

            const blockerIndices = new Map<string, number>();
            for (const b of blockers) {
              const idx = (blockerIndices.get(b.resourceType) ?? 0) + 1;
              blockerIndices.set(b.resourceType, idx);

              applyOpts.onResourceComplete({
                phase: b.resourceType,
                resourceType: b.resourceType,
                name: b.name,
                action: b.action,
                status: "failed",
                error:
                  "blockReason" in b && typeof b.blockReason === "string"
                    ? b.blockReason
                    : "Resource is blocked",
                index: idx,
                of: phaseTotals.get(b.resourceType) ?? blockers.length,
              });
            }

            send("complete", {
              operationId,
              applied: totalAppliedCount,
              failed: totalFailedCount,
              duration,
              plan,
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            eventLog?.pushExternal({
              type: "integration:operation",
              operationId,
              operationType: "apply",
              templateId: ctx.subjectId,
              targetLabel: ctx.target.label,
              hostname: ctx.target.hostname,
              applied: totalAppliedCount,
              failed: totalFailedCount,
              duration,
            });
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalAppliedCount,
                failedCount: totalFailedCount,
                blockedCount: blockers.length,
                completedAt,
              }),
            ).catch(() => {});
            return;
          }

          const result = await executePlan(ctx.hub, ctx.dt, plan, ctx.desired, applyOpts, snapshot);
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();

          if (ac.signal.aborted) {
            integrationLog.info(
              `apply cancelled · ${colors.green(String(totalAppliedCount))} applied · ${formatDuration(duration)}`,
            );
            send("cancelled", {
              operationId,
              applied: totalAppliedCount,
              failed: totalFailedCount,
              duration,
              plan: result.plan,
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalAppliedCount,
                failedCount: totalFailedCount,
                completedAt,
                error: "Cancelled",
              }),
            ).catch(() => {});
            return;
          }

          if (result.failed > 0) {
            integrationLog.warn(
              `apply done · ${colors.green(String(totalAppliedCount))} created · ${colors.yellow(String(totalFailedCount))} failed · ${formatDuration(duration)}`,
            );
          } else {
            integrationLog.success(
              `apply done · ${colors.bold(String(totalAppliedCount))} created · ${formatDuration(duration)}`,
            );
          }

          send("complete", {
            operationId,
            applied: totalAppliedCount,
            failed: totalFailedCount,
            duration,
            plan: result.plan,
          });

          for (const log of finalActivityLogs) {
            eventLog?.pushExternal(log);
          }
          eventLog?.pushExternal({
            type: "integration:operation",
            operationId,
            operationType: "apply",
            templateId: ctx.subjectId,
            targetLabel: ctx.target.label,
            hostname: ctx.target.hostname,
            applied: totalAppliedCount,
            failed: totalFailedCount,
            duration,
          });
          await appendIntegrationOperation(
            tracker.finalize({
              successCount: totalAppliedCount,
              failedCount: totalFailedCount,
              completedAt,
              ...(result.error ? { error: result.error } : {}),
            }),
          ).catch(() => {});
          return;
        } catch (err) {
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();

          if (ac.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            integrationLog.info(
              `apply cancelled · ${colors.green(String(totalAppliedCount))} applied · ${formatDuration(duration)}`,
            );
            send("cancelled", {
              operationId,
              applied: totalAppliedCount,
              failed: totalFailedCount,
              duration,
              plan: currentPlan ?? {
                sourceMode: "static",
                targetHost: ctx.target.hostname,
                scope: [],
                filters: {},
                entries: [],
              },
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalAppliedCount,
                failedCount: totalFailedCount,
                completedAt,
                error: "Cancelled",
              }),
            ).catch(() => {});
            return;
          }

          const message = formatThrownError(err);

          if (attempt < maxAttempts && isRetryableIntegrationError(err)) {
            integrationLog.warn(`apply attempt ${attempt} failed: ${message}, retrying in 3s...`);
            send("retrying", {
              operationId,
              attempt,
              maxAttempts,
              delayMs: 3000,
              error: message,
            });
            await sleepWithAbort(3000, ac.signal);
            continue;
          }

          integrationLog.error(`apply failed · ${message}`);
          for (const log of finalActivityLogs) {
            eventLog?.pushExternal(log);
          }
          await appendIntegrationOperation(
            tracker.finalize({
              successCount: totalAppliedCount,
              failedCount: totalFailedCount || 1,
              completedAt,
              error: message,
            }),
          ).catch(() => {});
          throw err;
        }
      }
    } catch (err) {
      const duration = Math.round(performance.now() - startTime);
      const completedAt = Date.now();
      if (!isOperationAbort(err, ac.signal)) throw err;
      send("cancelled", {
        operationId,
        applied: totalAppliedCount,
        failed: totalFailedCount,
        duration,
        plan: currentPlan ?? {
          sourceMode: "static",
          targetHost: "unknown",
          scope: [],
          filters: {},
          entries: [],
        },
      });
      if (tracker) {
        await appendIntegrationOperation(
          tracker.finalize({
            successCount: totalAppliedCount,
            failedCount: totalFailedCount,
            completedAt,
            error: "Cancelled",
          }),
        ).catch(() => {});
      }
    } finally {
      activeOperations.delete(operationId);
    }
  });
}

// --- Cleanup stream ---

export function handleCleanupStream(
  body: unknown,
  engine: Pick<RunningFactoryEngine, "getState">,
  eventLog?: EventLog | undefined,
  factoryName?: string | undefined,
): Response {
  return createSSEResponse(async (send, lifecycle) => {
    const operationId = crypto.randomUUID();
    const startTime = performance.now();
    const startedAt = Date.now();
    const ac = new AbortController();
    activeOperations.set(operationId, ac);
    lifecycle.onCancel(() => ac.abort());
    send("accepted", {
      operationId,
      type: "cleanup",
      ...extractStreamRequestLabels(body),
    });
    let totalDeletedCount = 0;
    let totalFailedCount = 0;
    let currentPlan: ApplyPlan | undefined;
    let tracker: ReturnType<typeof createIntegrationOperationTracker> | undefined;

    try {
      const cleanupContext = await resolveCleanupContext(body, engine, {
        signal: ac.signal,
        factoryName,
      });
      if (cleanupContext instanceof Response) {
        const errorBody = (await cleanupContext.json()) as { message?: string; hint?: string };
        send("error", {
          message: formatResponseErrorMessage(errorBody),
        });
        return;
      }
      throwIfOperationAborted(ac.signal);

      const { req, target, hub, dt, subjectId } = cleanupContext;
      touchTarget(req.targetId).catch(() => {});

      const scope = req.scope ?? DEFAULT_CLEANUP_SCOPE;

      const maxAttempts = 3;
      let attempt = 0;
      const finalActivityLogs: Parameters<NonNullable<EventLog>["pushExternal"]>[0][] = [];
      const trackerAsset = createIntegrationOperationTracker({
        operationId,
        operationType: "cleanup",
        factoryName: cleanupContext.factoryName,
        ...(cleanupContext.assetId !== undefined
          ? { assetId: cleanupContext.assetId }
          : { templateId: cleanupContext.templateId }),
        targetId: req.targetId,
        targetLabel: target.label,
        hostname: target.hostname,
        scope,
        instances: req.instances ?? "this",
        startedAt,
      });
      tracker = trackerAsset;

      while (attempt < maxAttempts) {
        attempt++;

        try {
          const basePlanOpts = {
            ...cleanupScopeOptions(cleanupContext),
            targetHost: target.hostname,
            scope,
            dryRun: false,
            signal: ac.signal,
          };

          const planResult = await buildCleanupPlan(hub, dt, basePlanOpts);
          currentPlan = planResult.plan;
          throwIfOperationAborted(ac.signal);
          const totalPlanned = planResult.plan.entries.length;
          const phaseTotals = computePhaseTotals(planResult.plan.entries);

          send("started", {
            operationId,
            type: "cleanup",
            ...(cleanupContext.assetId !== undefined
              ? { assetId: cleanupContext.assetId }
              : { templateId: cleanupContext.templateId }),
            targetLabel: target.label,
            totalPlanned,
            attempt,
            maxAttempts,
          });

          integrationLog.start(
            `cleanup ${colors.bold(subjectId)} ${colors.dim("\u2192")} ${colors.cyan(target.label)} · ${colors.bold(String(totalPlanned))} planned`,
          );

          let currentPhase = "";
          const cleanupOpts = {
            ...basePlanOpts,
            onProgress: (msg: string) => forwardExecutorLog(send, msg),
            onResourceComplete: (progress: ResourceProgress) => {
              if (progress.status === "success") {
                totalDeletedCount++;
              } else {
                totalFailedCount++;
              }

              trackerAsset.onResourceComplete(progress);
              if (progress.phase !== currentPhase) {
                currentPhase = progress.phase;
                send("phase", {
                  operationId,
                  phase: currentPhase,
                  total: phaseTotals.get(currentPhase) ?? 0,
                });
              }
              send("resource", {
                operationId,
                phase: progress.phase,
                name: progress.name,
                action: progress.action,
                status: progress.status,
                ...(progress.error ? { error: progress.error } : {}),
                index: progress.index,
                of: progress.of,
              });

              finalActivityLogs.push({
                type: "integration:resource",
                operationId,
                operationType: "cleanup",
                templateId: subjectId,
                targetLabel: target.label,
                hostname: target.hostname,
                phase: progress.phase,
                resourceType: progress.resourceType,
                resourceName: progress.name,
                action: progress.action,
                status: progress.status,
                ...(progress.error ? { error: progress.error } : {}),
              });
            },
          };

          if (planResult.plan.entries.length === 0) {
            const duration = Math.round(performance.now() - startTime);
            const completedAt = Date.now();
            integrationLog.info(`cleanup done · nothing to remove · ${formatDuration(duration)}`);
            send("complete", {
              operationId,
              deleted: totalDeletedCount,
              failed: totalFailedCount,
              duration,
              plan: planResult.plan,
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            eventLog?.pushExternal({
              type: "integration:operation",
              operationId,
              operationType: "cleanup",
              templateId: subjectId,
              targetLabel: target.label,
              hostname: target.hostname,
              applied: totalDeletedCount,
              failed: totalFailedCount,
              duration,
            });
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalDeletedCount,
                failedCount: totalFailedCount,
                completedAt,
              }),
            ).catch(() => {});
            return;
          }

          const result = await executeCleanup(hub, dt, planResult, cleanupOpts);
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();

          if (ac.signal.aborted) {
            integrationLog.info(
              `cleanup cancelled · ${colors.green(String(totalDeletedCount))} deleted · ${formatDuration(duration)}`,
            );
            send("cancelled", {
              operationId,
              deleted: totalDeletedCount,
              failed: totalFailedCount,
              duration,
              plan: result.plan,
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalDeletedCount,
                failedCount: totalFailedCount,
                completedAt,
                error: "Cancelled",
              }),
            ).catch(() => {});
            return;
          }

          if (result.failed > 0) {
            integrationLog.warn(
              `cleanup done · ${colors.green(String(totalDeletedCount))} deleted · ${colors.yellow(String(totalFailedCount))} failed · ${formatDuration(duration)}`,
            );
          } else {
            integrationLog.success(
              `cleanup done · ${colors.bold(String(totalDeletedCount))} deleted · ${formatDuration(duration)}`,
            );
          }

          send("complete", {
            operationId,
            deleted: totalDeletedCount,
            failed: totalFailedCount,
            duration,
            plan: result.plan,
          });

          for (const log of finalActivityLogs) {
            eventLog?.pushExternal(log);
          }
          eventLog?.pushExternal({
            type: "integration:operation",
            operationId,
            operationType: "cleanup",
            templateId: subjectId,
            targetLabel: target.label,
            hostname: target.hostname,
            applied: totalDeletedCount,
            failed: totalFailedCount,
            duration,
          });
          await appendIntegrationOperation(
            tracker.finalize({
              successCount: totalDeletedCount,
              failedCount: totalFailedCount,
              completedAt,
              ...(result.error ? { error: result.error } : {}),
            }),
          ).catch(() => {});
          return;
        } catch (err) {
          const duration = Math.round(performance.now() - startTime);
          const completedAt = Date.now();

          if (ac.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            integrationLog.info(
              `cleanup cancelled · ${colors.green(String(totalDeletedCount))} deleted · ${formatDuration(duration)}`,
            );
            send("cancelled", {
              operationId,
              deleted: totalDeletedCount,
              failed: totalFailedCount,
              duration,
              plan: currentPlan ?? {
                sourceMode: "static",
                targetHost: target.hostname,
                scope: [],
                filters: {},
                entries: [],
              },
            });
            for (const log of finalActivityLogs) {
              eventLog?.pushExternal(log);
            }
            await appendIntegrationOperation(
              tracker.finalize({
                successCount: totalDeletedCount,
                failedCount: totalFailedCount,
                completedAt,
                error: "Cancelled",
              }),
            ).catch(() => {});
            return;
          }

          const message = formatThrownError(err);

          if (attempt < maxAttempts && isRetryableIntegrationError(err)) {
            integrationLog.warn(`cleanup attempt ${attempt} failed: ${message}, retrying in 3s...`);
            send("retrying", {
              operationId,
              attempt,
              maxAttempts,
              delayMs: 3000,
              error: message,
            });
            await sleepWithAbort(3000, ac.signal);
            continue;
          }

          integrationLog.error(`cleanup failed · ${message}`);
          for (const log of finalActivityLogs) {
            eventLog?.pushExternal(log);
          }
          await appendIntegrationOperation(
            tracker.finalize({
              successCount: totalDeletedCount,
              failedCount: totalFailedCount || 1,
              completedAt,
              error: message,
            }),
          ).catch(() => {});
          throw err;
        }
      }
    } catch (err) {
      const duration = Math.round(performance.now() - startTime);
      const completedAt = Date.now();
      if (!isOperationAbort(err, ac.signal)) throw err;
      send("cancelled", {
        operationId,
        deleted: totalDeletedCount,
        failed: totalFailedCount,
        duration,
        plan: currentPlan ?? {
          sourceMode: "managed",
          targetHost: "unknown",
          scope: [],
          filters: {},
          entries: [],
        },
      });
      if (tracker) {
        await appendIntegrationOperation(
          tracker.finalize({
            successCount: totalDeletedCount,
            failedCount: totalFailedCount,
            completedAt,
            error: "Cancelled",
          }),
        ).catch(() => {});
      }
    } finally {
      activeOperations.delete(operationId);
    }
  });
}

function computePhaseTotals(
  entries: readonly { action: string; resourceType: string }[],
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const entry of entries) {
    totals.set(entry.resourceType, (totals.get(entry.resourceType) ?? 0) + 1);
  }
  return totals;
}

function extractStreamRequestLabels(body: unknown): {
  readonly targetId?: string | undefined;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
} {
  if (typeof body !== "object" || body === null) return {};
  const record = body as Record<string, unknown>;
  const labels: {
    targetId?: string | undefined;
    templateId?: string | undefined;
    assetId?: string | undefined;
  } = {};
  for (const key of ["targetId", "templateId", "assetId"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) labels[key] = value;
  }
  return labels;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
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
