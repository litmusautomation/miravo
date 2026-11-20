import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IntegrationOperationRecord } from "@miravo/shared";
import type { ResourceProgress } from "./le-apply.ts";
import {
  appendIntegrationOperation,
  createIntegrationOperationTracker,
  listIntegrationOperations,
} from "./le-integration-operations.ts";

let testHome = "";
let prevMiravoHome: string | undefined;

beforeEach(async () => {
  prevMiravoHome = Bun.env["MIRAVO_HOME"];
  testHome = await mkdtemp(join(tmpdir(), "miravo-integration-ops-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
});

afterEach(async () => {
  if (prevMiravoHome === undefined) {
    delete Bun.env["MIRAVO_HOME"];
  } else {
    Bun.env["MIRAVO_HOME"] = prevMiravoHome;
  }
  await rm(testHome, { recursive: true, force: true });
});

function progress(overrides: Partial<ResourceProgress>): ResourceProgress {
  return {
    phase: "device",
    resourceType: "device",
    name: "pump-001",
    action: "create",
    status: "success",
    index: 1,
    of: 1,
    ...overrides,
  };
}

describe("le-integration-operations", () => {
  test("tracker aggregates resource action counts and derives partial status", () => {
    const tracker = createIntegrationOperationTracker({
      operationId: "op-1",
      operationType: "apply",
      factoryName: "factory-a",
      templateId: "smart-factory",
      targetId: "env-1",
      targetLabel: "Prod LE",
      hostname: "10.0.0.10",
      scope: ["devices", "models", "assets"],
      startedAt: 1_700_000_000_000,
    });

    tracker.onResourceComplete(progress({ resourceType: "device", action: "create" }));
    tracker.onResourceComplete(
      progress({
        phase: "model",
        resourceType: "model",
        action: "create",
        status: "failed",
        error: "import failed",
      }),
    );

    const record = tracker.finalize({
      successCount: 1,
      failedCount: 1,
      completedAt: 1_700_000_001_000,
    });

    expect(record.status).toBe("partial");
    expect(record.resourceCounts.device.create).toBe(1);
    expect(record.resourceCounts.model.create).toBe(1);
    expect(record.resourceCounts.model.failed).toBe(1);
    expect(record.durationMs).toBe(1000);
  });

  test("tracker records noop progress in resource breakdown counts", () => {
    const tracker = createIntegrationOperationTracker({
      operationId: "op-noop",
      operationType: "apply",
      factoryName: "factory-a",
      templateId: "smart-factory",
      targetId: "env-1",
      targetLabel: "Prod LE",
      hostname: "10.0.0.10",
      scope: ["models"],
      startedAt: 1_700_000_000_000,
    });

    tracker.onResourceComplete(progress({ phase: "model", resourceType: "model", action: "noop" }));

    const record = tracker.finalize({
      successCount: 0,
      failedCount: 0,
      completedAt: 1_700_000_000_500,
    });

    expect(record.status).toBe("noop");
    expect(record.resourceCounts.model.total).toBe(1);
    expect(record.resourceCounts.model.create).toBe(0);
    expect(record.resourceCounts.model.noop).toBe(1);
    expect(record.resourceCounts.model.failed).toBe(0);
  });

  test("append + list supports ordering, filtering, and offset pagination", async () => {
    const base = {
      schemaVersion: 1 as const,
      factoryName: "factory-a",
      targetId: "env-1",
      targetLabel: "Prod LE",
      hostname: "10.0.0.10",
      scope: ["devices", "models", "assets"],
      blockedCount: 0,
      resourceCounts: {
        device: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        model: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        asset: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        "param-sync": { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
      },
    };

    const op1: IntegrationOperationRecord = {
      ...base,
      operationId: "op-1",
      operationType: "apply",
      status: "success",
      templateId: "smart-factory",
      successCount: 4,
      failedCount: 0,
      startedAt: 1000,
      completedAt: 2000,
      durationMs: 1000,
    };
    const op2: IntegrationOperationRecord = {
      ...base,
      operationId: "op-2",
      operationType: "cleanup",
      status: "success",
      templateId: "smart-factory",
      successCount: 4,
      failedCount: 0,
      startedAt: 3000,
      completedAt: 4000,
      durationMs: 1000,
    };

    await appendIntegrationOperation(op1);
    await appendIntegrationOperation(op2);

    const page1 = await listIntegrationOperations({ limit: 1, offset: 0 });
    expect(page1.operations).toHaveLength(1);
    expect(page1.operations[0]?.operationId).toBe("op-2");
    expect(page1.total).toBe(2);
    expect(page1.hasMore).toBe(true);

    const page2 = await listIntegrationOperations({ limit: 5, offset: 1 });
    expect(page2.operations).toHaveLength(1);
    expect(page2.operations[0]?.operationId).toBe("op-1");
    expect(page2.total).toBe(2);
    expect(page2.hasMore).toBe(false);

    const applyOnly = await listIntegrationOperations({ type: "apply" });
    expect(applyOnly.operations).toHaveLength(1);
    expect(applyOnly.total).toBe(1);
    expect(applyOnly.operations[0]?.operationType).toBe("apply");
  });

  test("offset pagination does not drop rows when completedAt ties", async () => {
    const base = {
      schemaVersion: 1 as const,
      factoryName: "factory-a",
      targetId: "env-1",
      targetLabel: "Prod LE",
      hostname: "10.0.0.10",
      scope: ["devices", "models", "assets"],
      blockedCount: 0,
      resourceCounts: {
        device: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        model: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        asset: { create: 1, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 1 },
        "param-sync": { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 },
      },
    };

    const opA: IntegrationOperationRecord = {
      ...base,
      operationId: "op-a",
      operationType: "apply",
      status: "success",
      templateId: "t1",
      successCount: 1,
      failedCount: 0,
      startedAt: 1000,
      completedAt: 5000,
      durationMs: 4000,
    };
    const opB: IntegrationOperationRecord = {
      ...base,
      operationId: "op-b",
      operationType: "cleanup",
      status: "success",
      templateId: "t1",
      successCount: 1,
      failedCount: 0,
      startedAt: 3000,
      completedAt: 5000,
      durationMs: 2000,
    };

    await appendIntegrationOperation(opA);
    await appendIntegrationOperation(opB);

    const p1 = await listIntegrationOperations({ limit: 1, offset: 0 });
    const p2 = await listIntegrationOperations({ limit: 1, offset: 1 });
    expect(p1.total).toBe(2);
    expect(p2.total).toBe(2);
    expect(new Set([p1.operations[0]?.operationId, p2.operations[0]?.operationId])).toEqual(
      new Set(["op-a", "op-b"]),
    );
  });

  test("record carries factory, template and target, and survives a write and read", async () => {
    const tracker = createIntegrationOperationTracker({
      operationId: "op-subject",
      operationType: "apply",
      factoryName: "plant-7",
      templateId: "line-one",
      targetId: "env-9",
      targetLabel: "Edge 9",
      hostname: "10.0.0.9",
      scope: ["devices"],
      startedAt: 1000,
    });
    const record = tracker.finalize({ successCount: 1, failedCount: 0, completedAt: 2000 });
    expect(record.factoryName).toBe("plant-7");
    expect(record.templateId).toBe("line-one");
    expect(record.assetId).toBeUndefined();
    expect(record.targetId).toBe("env-9");

    await appendIntegrationOperation(record);
    const page = await listIntegrationOperations({ templateId: "line-one", targetId: "env-9" });
    expect(page.operations).toHaveLength(1);
    expect(page.operations[0]?.factoryName).toBe("plant-7");
  });

  test("standalone asset cleanup records carry the asset id and instance scope, and filter by id", async () => {
    const tracker = createIntegrationOperationTracker({
      operationId: "op-asset",
      operationType: "cleanup",
      factoryName: "plant-7",
      assetId: "motor-001",
      targetId: "env-9",
      targetLabel: "Edge 9",
      hostname: "10.0.0.9",
      scope: ["assets"],
      instances: "all",
      startedAt: 1000,
    });
    const record = tracker.finalize({ successCount: 2, failedCount: 0, completedAt: 2000 });
    expect(record.assetId).toBe("motor-001");
    expect(record.templateId).toBeUndefined();

    await appendIntegrationOperation(record);
    const page = await listIntegrationOperations({ assetId: "motor-001" });
    expect(page.total).toBe(1);
    expect(page.operations[0]?.instances).toBe("all");
    expect((await listIntegrationOperations({ assetId: "motor-002" })).total).toBe(0);
    expect((await listIntegrationOperations({ templateId: "motor-001" })).total).toBe(0);
  });
});
