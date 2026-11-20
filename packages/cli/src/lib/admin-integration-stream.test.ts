import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { ContentCatalog, EventLog } from "@miravo/core";
import type { IntegrationOperationRecord } from "@miravo/shared";
import * as adminIntegrationRoutes from "./admin-handlers/integrations/index.ts";
import {
  cancelOperation,
  handleApplyStream,
  handleCleanupStream,
} from "./admin-integration-stream.ts";
import * as leApply from "./le/le-apply.ts";
import * as leCleanup from "./le/le-cleanup.ts";
import { LEClientError } from "./le/le-client.ts";
import type { LEDeviceHub } from "./le/le-devicehub.ts";
import type { LEDigitalTwins } from "./le/le-digital-twins.ts";
import * as leOperations from "./le/le-integration-operations.ts";
import type { ApplyPlan, ApplyScope, PlanEntry } from "./le/le-plan.ts";
import type { LETarget } from "./le/le-targets.ts";
import * as leTargets from "./le/le-targets.ts";

type ApplyContext = {
  readonly req: {
    readonly targetId: string;
    readonly templateId?: string;
    readonly ifUnmanaged?: "fail" | "skip";
    readonly scope?: readonly string[];
  };
  readonly target: LETarget;
  readonly miravoId: string;
  readonly factoryName: string;
  readonly templateId: string;
  readonly subjectId: string;
  readonly hub: LEDeviceHub;
  readonly dt: LEDigitalTwins;
  readonly desired: {
    readonly devices: readonly unknown[];
    readonly models: readonly unknown[];
    readonly assets: readonly unknown[];
  };
  readonly portDecisions: readonly {
    readonly protocol: "mqtt" | "opcua" | "modbus";
    readonly port: number;
    readonly source: "live" | "template" | "default";
    readonly templatePort?: number | undefined;
  }[];
};

type CleanupContext = {
  readonly req: {
    readonly targetId: string;
    readonly templateId?: string;
    readonly scope?: readonly string[];
  };
  readonly target: LETarget;
  readonly miravoId: string;
  readonly factoryName: string;
  readonly templateId: string;
  readonly subjectId: string;
  readonly hub: LEDeviceHub;
  readonly dt: LEDigitalTwins;
  readonly scope: ApplyScope[];
};

type TrackerSummary = {
  readonly successCount: number;
  readonly failedCount: number;
  readonly blockedCount: number;
  readonly progressCount: number;
  readonly error?: string | undefined;
};

type ParsedSSEEvent = {
  readonly event: string;
  readonly data: Record<string, unknown>;
};

const APPLY_PLAN_ATTEMPTS = [
  createPlan("le-host", "miravo-host", [
    { action: "create", resourceType: "device", name: "dev-1" },
    { action: "create", resourceType: "device", name: "dev-2" },
  ]),
  createPlan("le-host", "miravo-host", [
    { action: "create", resourceType: "device", name: "dev-2" },
  ]),
] as const;

const CLEANUP_PLAN_ATTEMPTS = [
  createPlan("le-host", undefined, [
    { action: "delete", resourceType: "device", name: "dev-1" },
    { action: "delete", resourceType: "device", name: "dev-2" },
  ]),
  createPlan("le-host", undefined, [{ action: "delete", resourceType: "device", name: "dev-2" }]),
] as const;

const TEST_CATALOG = {} as ContentCatalog;
const TEST_ENGINE = {} as Parameters<typeof handleApplyStream>[3];

afterEach(() => {
  mock.restore();
});

describe("admin-integration-stream retry accounting", () => {
  test("apply complete does not retry after partial execution failures", async () => {
    let applyBuildCallCount = 0;
    let _applyExecuteCallCount = 0;
    const appendedOperations: Array<IntegrationOperationRecord & TrackerSummary> = [];

    using resolveApplyContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveApplyContext",
    ).mockResolvedValue({
      req: {
        targetId: "env-1",
        templateId: "smart-factory",
        ifUnmanaged: "fail",
        scope: [],
      },
      target: {
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      },
      miravoId: "instance-a",
      factoryName: "factory-a",
      templateId: "smart-factory",
      subjectId: "smart-factory",
      hub: {} as unknown as LEDeviceHub,
      dt: {} as unknown as LEDigitalTwins,
      desired: { devices: [], models: [], assets: [] },
      portDecisions: [],
    } satisfies ApplyContext);
    using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(async () => {
      const plan = latestAttemptPlan(APPLY_PLAN_ATTEMPTS, applyBuildCallCount);
      applyBuildCallCount++;
      return { plan, snapshot: {} as never };
    });
    using executePlanSpy = spyOn(leApply, "executePlan").mockImplementation(
      async (
        _hub,
        _dt,
        plan,
        _desired,
        opts: { onResourceComplete?: ((progress: leApply.ResourceProgress) => void) | undefined },
      ) => {
        _applyExecuteCallCount++;
        opts.onResourceComplete?.({
          phase: "model",
          resourceType: "model",
          name: "model-1",
          action: "create",
          status: "success",
          index: 1,
          of: 2,
        });
        opts.onResourceComplete?.({
          phase: "model",
          resourceType: "model",
          name: "model-2",
          action: "create",
          status: "failed",
          error: "schema mismatch",
          index: 2,
          of: 2,
        });
        return {
          plan,
          applied: 1,
          failed: 1,
          failedEntries: [],
          error: "schema mismatch",
        };
      },
    );
    using createTrackerSpy = spyOn(
      leOperations,
      "createIntegrationOperationTracker",
    ).mockImplementation(() => {
      let progressCount = 0;
      return {
        onResourceComplete() {
          progressCount++;
        },
        finalize(input) {
          return buildOperationRecord(input, progressCount);
        },
      };
    });
    spyOn(leOperations, "appendIntegrationOperation").mockImplementation(async (record) => {
      appendedOperations.push(record as IntegrationOperationRecord & TrackerSummary);
    });
    using retryTimerSpy = spyOn(globalThis, "setTimeout").mockImplementation(
      createImmediateSetTimeout(),
    );

    const pushedEvents: unknown[] = [];
    const eventLog = {
      pushExternal(event: unknown) {
        pushedEvents.push(event);
      },
    } as unknown as EventLog;

    const response = handleApplyStream({}, TEST_CATALOG, eventLog, TEST_ENGINE);
    const events = await readSSE(response);
    const complete = events.find((event) => event.event === "complete");

    expect(resolveApplyContextSpy).toHaveBeenCalledTimes(1);
    expect(buildApplyPlanSpy).toHaveBeenCalledTimes(1);
    expect(executePlanSpy).toHaveBeenCalledTimes(1);
    expect(createTrackerSpy).toHaveBeenCalledTimes(1);
    expect(retryTimerSpy).toHaveBeenCalledTimes(0);
    expect(complete?.data).toEqual(
      expect.objectContaining({
        applied: 1,
        failed: 1,
      }),
    );
    expect(pushedEvents).toHaveLength(3);
    expect(pushedEvents.at(-1)).toEqual(
      expect.objectContaining({
        type: "integration:operation",
        operationType: "apply",
        applied: 1,
        failed: 1,
      }),
    );
    expect(appendedOperations).toEqual([
      expect.objectContaining({
        successCount: 1,
        failedCount: 1,
        blockedCount: 0,
        progressCount: 2,
      }),
    ]);
  });

  test("cleanup complete does not retry after partial execution failures", async () => {
    const appendedOperations: Array<IntegrationOperationRecord & TrackerSummary> = [];
    const cleanupPlan = CLEANUP_PLAN_ATTEMPTS[0];
    if (!cleanupPlan) {
      throw new Error("Expected cleanup retry fixture plan.");
    }

    using resolveCleanupContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveCleanupContext",
    ).mockResolvedValue({
      req: {
        targetId: "env-1",
        templateId: "smart-factory",
        scope: [],
      },
      target: {
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      },
      miravoId: "instance-a",
      factoryName: "factory-a",
      templateId: "smart-factory",
      subjectId: "smart-factory",
      hub: {} as unknown as LEDeviceHub,
      dt: {} as unknown as LEDigitalTwins,
      scope: [],
    } satisfies CleanupContext);
    using touchTargetSpy = spyOn(leTargets, "touchTarget").mockResolvedValue();
    using buildCleanupPlanSpy = spyOn(leCleanup, "buildCleanupPlan").mockResolvedValue({
      plan: cleanupPlan,
      snapshot: {} as never,
    });
    using executeCleanupSpy = spyOn(leCleanup, "executeCleanup").mockImplementation(
      async (
        _hub,
        _dt,
        planResult,
        opts: { onResourceComplete?: ((progress: leApply.ResourceProgress) => void) | undefined },
      ) => {
        opts.onResourceComplete?.({
          phase: "device",
          resourceType: "device",
          name: "dev-1",
          action: "delete",
          status: "success",
          index: 1,
          of: 2,
        });
        opts.onResourceComplete?.({
          phase: "device",
          resourceType: "device",
          name: "dev-2",
          action: "delete",
          status: "failed",
          error: "transient failure",
          index: 2,
          of: 2,
        });
        return {
          plan: planResult.plan,
          deleted: 1,
          failed: 1,
          failedEntries: [],
          error: "transient failure",
        };
      },
    );
    using createTrackerSpy = spyOn(
      leOperations,
      "createIntegrationOperationTracker",
    ).mockImplementation(() => {
      let progressCount = 0;
      return {
        onResourceComplete() {
          progressCount++;
        },
        finalize(input) {
          return buildOperationRecord(input, progressCount);
        },
      };
    });
    spyOn(leOperations, "appendIntegrationOperation").mockImplementation(async (record) => {
      appendedOperations.push(record as IntegrationOperationRecord & TrackerSummary);
    });
    using retryTimerSpy = spyOn(globalThis, "setTimeout").mockImplementation(
      createImmediateSetTimeout(),
    );

    const pushedEvents: unknown[] = [];
    const eventLog = {
      pushExternal(event: unknown) {
        pushedEvents.push(event);
      },
    } as unknown as EventLog;

    const response = handleCleanupStream(
      { targetId: "env-1", templateId: "smart-factory" },
      TEST_ENGINE,
      eventLog,
    );
    const events = await readSSE(response);
    const complete = events.find((event) => event.event === "complete");

    expect(resolveCleanupContextSpy).toHaveBeenCalledTimes(1);
    expect(touchTargetSpy).toHaveBeenCalledTimes(1);
    expect(buildCleanupPlanSpy).toHaveBeenCalledTimes(1);
    expect(executeCleanupSpy).toHaveBeenCalledTimes(1);
    expect(createTrackerSpy).toHaveBeenCalledTimes(1);
    expect(retryTimerSpy).toHaveBeenCalledTimes(0);
    expect(complete?.data).toEqual(
      expect.objectContaining({
        deleted: 1,
        failed: 1,
      }),
    );
    expect(pushedEvents).toHaveLength(3);
    expect(pushedEvents.at(-1)).toEqual(
      expect.objectContaining({
        type: "integration:operation",
        operationType: "cleanup",
        applied: 1,
        failed: 1,
      }),
    );
    expect(appendedOperations).toEqual([
      expect.objectContaining({
        successCount: 1,
        failedCount: 1,
        blockedCount: 0,
        progressCount: 2,
      }),
    ]);
  });

  test("apply cancellation interrupts retry delay without starting the next attempt", async () => {
    let applyExecuteCallCount = 0;
    const appendedOperations: Array<IntegrationOperationRecord & TrackerSummary> = [];

    using resolveApplyContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveApplyContext",
    ).mockResolvedValue({
      req: {
        targetId: "env-1",
        templateId: "smart-factory",
        ifUnmanaged: "fail",
        scope: [],
      },
      target: {
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      },
      miravoId: "instance-a",
      factoryName: "factory-a",
      templateId: "smart-factory",
      subjectId: "smart-factory",
      hub: {} as unknown as LEDeviceHub,
      dt: {} as unknown as LEDigitalTwins,
      desired: { devices: [], models: [], assets: [] },
      portDecisions: [],
    } satisfies ApplyContext);
    using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(async () => {
      return { plan: APPLY_PLAN_ATTEMPTS[0], snapshot: {} as never };
    });
    using executePlanSpy = spyOn(leApply, "executePlan").mockImplementation(
      async (
        _hub,
        _dt,
        _plan,
        _desired,
        opts: { onResourceComplete?: ((progress: leApply.ResourceProgress) => void) | undefined },
      ) => {
        applyExecuteCallCount++;
        if (applyExecuteCallCount > 1) {
          throw new Error("Retry should not start after cancellation.");
        }
        opts.onResourceComplete?.({
          phase: "device",
          resourceType: "device",
          name: "dev-1",
          action: "create",
          status: "failed",
          error: "transient failure",
          index: 1,
          of: 2,
        });
        throw new LEClientError(
          "LE /devicehub/v2 returned 502: bad gateway",
          "retry later",
          "/devicehub/v2",
          502,
        );
      },
    );
    using createTrackerSpy = spyOn(
      leOperations,
      "createIntegrationOperationTracker",
    ).mockImplementation(() => {
      let progressCount = 0;
      return {
        onResourceComplete() {
          progressCount++;
        },
        finalize(input) {
          return buildOperationRecord(input, progressCount);
        },
      };
    });
    spyOn(leOperations, "appendIntegrationOperation").mockImplementation(async (record) => {
      appendedOperations.push(record as IntegrationOperationRecord & TrackerSummary);
    });

    const response = handleApplyStream({}, TEST_CATALOG, undefined, TEST_ENGINE);
    const events = await readSSEWithHook(response, (event) => {
      if (event.event === "retrying") {
        expect(cancelOperation(String(event.data["operationId"]))).toBe(true);
      }
    });
    await Bun.sleep(0);
    const cancelled = events.find((event) => event.event === "cancelled");

    expect(resolveApplyContextSpy).toHaveBeenCalledTimes(1);
    expect(buildApplyPlanSpy).toHaveBeenCalledTimes(1);
    expect(executePlanSpy).toHaveBeenCalledTimes(1);
    expect(createTrackerSpy).toHaveBeenCalledTimes(1);
    expect(cancelled?.data).toEqual(
      expect.objectContaining({
        applied: 0,
        failed: 1,
      }),
    );
    expect(events.some((event) => event.event === "error")).toBe(false);
  });

  test("apply cancellation interrupts context resolution before planning", async () => {
    let contextSignal: AbortSignal | undefined;

    using resolveApplyContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveApplyContext",
    ).mockImplementation(async (_body, _catalog, _engine, options) => {
      contextSignal = options?.signal;
      return waitForAbort(options?.signal);
    });
    using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(async () => {
      throw new Error("Planning should not start after cancellation.");
    });

    const response = handleApplyStream(
      { targetId: "env-1", templateId: "smart-factory" },
      TEST_CATALOG,
      undefined,
      TEST_ENGINE,
    );
    const events = await readSSEWithHook(response, (event) => {
      if (event.event === "accepted") {
        expect(cancelOperation(String(event.data["operationId"]))).toBe(true);
      }
    });
    const cancelled = events.find((event) => event.event === "cancelled");

    expect(resolveApplyContextSpy).toHaveBeenCalledTimes(1);
    expect(buildApplyPlanSpy).toHaveBeenCalledTimes(0);
    expect(contextSignal?.aborted).toBe(true);
    expect(cancelled?.data).toEqual(
      expect.objectContaining({
        applied: 0,
        failed: 0,
      }),
    );
  });

  test("apply client disconnect aborts plan discovery", async () => {
    const planStarted = deferred();
    const operationSaved = deferred();
    let planSignal: AbortSignal | undefined;
    const appendedOperations: Array<IntegrationOperationRecord & TrackerSummary> = [];

    using resolveApplyContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveApplyContext",
    ).mockResolvedValue({
      req: {
        targetId: "env-1",
        templateId: "smart-factory",
        ifUnmanaged: "fail",
        scope: [],
      },
      target: {
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      },
      miravoId: "instance-a",
      factoryName: "factory-a",
      templateId: "smart-factory",
      subjectId: "smart-factory",
      hub: {} as unknown as LEDeviceHub,
      dt: {} as unknown as LEDigitalTwins,
      desired: { devices: [], models: [], assets: [] },
      portDecisions: [],
    } satisfies ApplyContext);
    using touchTargetSpy = spyOn(leTargets, "touchTarget").mockResolvedValue();
    using buildApplyPlanSpy = spyOn(leApply, "buildApplyPlan").mockImplementation(
      async (_hub, _dt, _desired, opts) => {
        planSignal = opts.signal;
        planStarted.resolve();
        return waitForAbort(opts.signal);
      },
    );
    using executePlanSpy = spyOn(leApply, "executePlan").mockImplementation(async () => {
      throw new Error("Apply execution should not start after stream disconnect.");
    });
    using createTrackerSpy = spyOn(
      leOperations,
      "createIntegrationOperationTracker",
    ).mockImplementation(() => ({
      onResourceComplete() {},
      finalize(input) {
        return buildOperationRecord(input, 0);
      },
    }));
    using appendOperationSpy = spyOn(leOperations, "appendIntegrationOperation").mockImplementation(
      async (record) => {
        appendedOperations.push(record as IntegrationOperationRecord & TrackerSummary);
        operationSaved.resolve();
      },
    );

    const response = handleApplyStream({}, TEST_CATALOG, undefined, TEST_ENGINE);
    await planStarted.promise;
    await response.body?.cancel();
    await operationSaved.promise;

    expect(resolveApplyContextSpy).toHaveBeenCalledTimes(1);
    expect(touchTargetSpy).toHaveBeenCalledTimes(1);
    expect(buildApplyPlanSpy).toHaveBeenCalledTimes(1);
    expect(executePlanSpy).toHaveBeenCalledTimes(0);
    expect(createTrackerSpy).toHaveBeenCalledTimes(1);
    expect(appendOperationSpy).toHaveBeenCalledTimes(1);
    expect(planSignal?.aborted).toBe(true);
    expect(appendedOperations).toEqual([
      expect.objectContaining({
        error: "Cancelled",
        successCount: 0,
        failedCount: 0,
        progressCount: 0,
      }),
    ]);
  });

  test("cleanup client disconnect aborts plan discovery", async () => {
    const planStarted = deferred();
    const operationSaved = deferred();
    let planSignal: AbortSignal | undefined;
    const appendedOperations: Array<IntegrationOperationRecord & TrackerSummary> = [];

    using resolveCleanupContextSpy = spyOn(
      adminIntegrationRoutes,
      "resolveCleanupContext",
    ).mockResolvedValue({
      req: {
        targetId: "env-1",
        templateId: "smart-factory",
        scope: [],
      },
      target: {
        id: "env-1",
        integrationId: leTargets.DEFAULT_INTEGRATION_ID,
        label: "Detroit",
        hostname: "le-host",
        apiToken: "token",
        sourceHostname: "miravo-host",
      },
      miravoId: "instance-a",
      factoryName: "factory-a",
      templateId: "smart-factory",
      subjectId: "smart-factory",
      hub: {} as unknown as LEDeviceHub,
      dt: {} as unknown as LEDigitalTwins,
      scope: [],
    } satisfies CleanupContext);
    using touchTargetSpy = spyOn(leTargets, "touchTarget").mockResolvedValue();
    using buildCleanupPlanSpy = spyOn(leCleanup, "buildCleanupPlan").mockImplementation(
      async (_hub, _dt, opts) => {
        planSignal = opts.signal;
        planStarted.resolve();
        return waitForAbort(opts.signal);
      },
    );
    using executeCleanupSpy = spyOn(leCleanup, "executeCleanup").mockImplementation(async () => {
      throw new Error("Cleanup execution should not start after stream disconnect.");
    });
    using createTrackerSpy = spyOn(
      leOperations,
      "createIntegrationOperationTracker",
    ).mockImplementation(() => ({
      onResourceComplete() {},
      finalize(input) {
        return buildOperationRecord(input, 0);
      },
    }));
    using appendOperationSpy = spyOn(leOperations, "appendIntegrationOperation").mockImplementation(
      async (record) => {
        appendedOperations.push(record as IntegrationOperationRecord & TrackerSummary);
        operationSaved.resolve();
      },
    );

    const response = handleCleanupStream(
      { targetId: "env-1", templateId: "smart-factory" },
      TEST_ENGINE,
    );
    await planStarted.promise;
    await response.body?.cancel();
    await operationSaved.promise;

    expect(resolveCleanupContextSpy).toHaveBeenCalledTimes(1);
    expect(touchTargetSpy).toHaveBeenCalledTimes(1);
    expect(buildCleanupPlanSpy).toHaveBeenCalledTimes(1);
    expect(executeCleanupSpy).toHaveBeenCalledTimes(0);
    expect(createTrackerSpy).toHaveBeenCalledTimes(1);
    expect(appendOperationSpy).toHaveBeenCalledTimes(1);
    expect(planSignal?.aborted).toBe(true);
    expect(appendedOperations).toEqual([
      expect.objectContaining({
        error: "Cancelled",
        successCount: 0,
        failedCount: 0,
        progressCount: 0,
      }),
    ]);
  });
});

function createPlan(
  targetHost: string,
  sourceHostname: string | undefined,
  entries: readonly Pick<PlanEntry, "action" | "resourceType" | "name">[],
): ApplyPlan {
  return {
    sourceMode: sourceHostname ? "static" : "managed",
    targetHost,
    sourceHostname,
    scope: [],
    filters: {},
    entries,
  };
}

function latestAttemptPlan<T>(attempts: readonly T[], index: number): T {
  const plan = attempts[index] ?? attempts.at(-1);
  if (plan !== undefined) return plan;
  throw new Error("Expected at least one retry plan.");
}

function buildOperationRecord(
  input: Parameters<
    ReturnType<typeof leOperations.createIntegrationOperationTracker>["finalize"]
  >[0],
  progressCount: number,
): IntegrationOperationRecord & TrackerSummary {
  return {
    schemaVersion: 1,
    operationId: "op-1",
    operationType: "apply",
    status: input.failedCount > 0 ? "partial" : "success",
    factoryName: "factory-a",
    templateId: "smart-factory",
    targetId: "env-1",
    targetLabel: "Detroit",
    hostname: "le-host",
    scope: [],
    successCount: input.successCount,
    failedCount: input.failedCount,
    blockedCount: input.blockedCount ?? 0,
    startedAt: 0,
    completedAt: 0,
    durationMs: 0,
    resourceCounts: {
      device: { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
      model: { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
      asset: { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
      "param-sync": { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
    },
    progressCount,
    ...(input.error ? { error: input.error } : {}),
  };
}

function createImmediateSetTimeout(): typeof setTimeout {
  return Object.assign(
    ((handler: Parameters<typeof setTimeout>[0], _timeout?: number, ..._args: unknown[]) => {
      if (typeof handler === "function") {
        handler();
      }
      return 0 as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    { __promisify__: setTimeout.__promisify__ },
  );
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolve: () => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function waitForAbort<T>(signal: AbortSignal | undefined): Promise<T> {
  if (!signal) {
    return Promise.reject(new Error("Expected operation abort signal."));
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException("Operation cancelled.", "AbortError"));
  }
  return new Promise<T>((_, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new DOMException("Operation cancelled.", "AbortError")),
      { once: true },
    );
  });
}

async function readSSE(response: Response): Promise<readonly ParsedSSEEvent[]> {
  const text = await response.text();
  return text
    .trim()
    .split("\n\n")
    .filter((chunk) => chunk.length > 0)
    .map(parseSSEChunk);
}

async function readSSEWithHook(
  response: Response,
  onEvent: (event: ParsedSSEEvent) => void,
): Promise<readonly ParsedSSEEvent[]> {
  if (!response.body) {
    throw new Error("Expected SSE response body.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: ParsedSSEEvent[] = [];
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (chunk.trim().length > 0) {
        const event = parseSSEChunk(chunk);
        events.push(event);
        onEvent(event);
      }
      boundary = buffer.indexOf("\n\n");
    }
  }

  const tail = buffer.trim();
  if (tail.length > 0) {
    const event = parseSSEChunk(tail);
    events.push(event);
    onEvent(event);
  }

  return events;
}

function parseSSEChunk(chunk: string): ParsedSSEEvent {
  const lines = chunk.split("\n");
  const event = lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "";
  const data = lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}";
  return { event, data: JSON.parse(data) as Record<string, unknown> };
}
