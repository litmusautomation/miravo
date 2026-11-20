import { appendFile, chmod } from "node:fs/promises";
import type { IntegrationCleanupInstances, IntegrationOperationRecord } from "@miravo/shared";
import { IntegrationOperationRecordSchema } from "@miravo/shared/admin";
import { z } from "zod";
import type { ResourceProgress } from "./le-apply.ts";
import type { ApplyScope } from "./le-plan.ts";
import { ensureIntegrationsDir, operationsFilePath } from "./le-targets.ts";

const MAX_OPERATION_ENTRIES = 10_000;
const OPERATIONS_FILE_MODE = 0o600;

const IntegrationResourceTypeSchema = z.enum(["device", "model", "asset", "param-sync"]);
const IntegrationResourceActionSchema = z.enum(["create", "update", "replace", "delete", "noop"]);

type IntegrationOperationType = IntegrationOperationRecord["operationType"];
type IntegrationResourceType = z.infer<typeof IntegrationResourceTypeSchema>;
type IntegrationResourceAction = z.infer<typeof IntegrationResourceActionSchema>;

type MutableActionCounts = {
  create: number;
  update: number;
  replace: number;
  delete: number;
  noop: number;
  failed: number;
  total: number;
};

type MutableResourceCounts = Record<IntegrationResourceType, MutableActionCounts>;

interface IntegrationOperationsQuery {
  readonly type?: IntegrationOperationType | undefined;
  readonly targetId?: string | undefined;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

interface IntegrationOperationsPage {
  readonly operations: readonly IntegrationOperationRecord[];
  readonly total: number;
  readonly hasMore: boolean;
}

interface IntegrationOperationTrackerInput {
  readonly operationId: string;
  readonly operationType: IntegrationOperationType;
  readonly factoryName: string;
  readonly templateId?: string | undefined;
  readonly assetId?: string | undefined;
  readonly targetId?: string | undefined;
  readonly targetLabel?: string | undefined;
  readonly hostname: string;
  readonly scope: readonly ApplyScope[];
  readonly instances?: IntegrationCleanupInstances | undefined;
  readonly startedAt: number;
}

interface IntegrationOperationFinalizeInput {
  readonly successCount: number;
  readonly failedCount: number;
  readonly blockedCount?: number | undefined;
  readonly completedAt?: number | undefined;
  readonly error?: string | undefined;
}

interface IntegrationOperationTracker {
  onResourceComplete(progress: ResourceProgress): void;
  finalize(input: IntegrationOperationFinalizeInput): IntegrationOperationRecord;
}

let writeQueue: Promise<void> = Promise.resolve();

function nextWrite(task: () => Promise<void>): Promise<void> {
  writeQueue = writeQueue.then(task, task);
  return writeQueue;
}

function createEmptyActionCounts(): MutableActionCounts {
  return { create: 0, update: 0, replace: 0, delete: 0, noop: 0, failed: 0, total: 0 };
}

function createEmptyResourceCounts(): MutableResourceCounts {
  return {
    device: createEmptyActionCounts(),
    model: createEmptyActionCounts(),
    asset: createEmptyActionCounts(),
    "param-sync": createEmptyActionCounts(),
  };
}

function normalizeResourceType(raw: string): IntegrationResourceType | null {
  const parsed = IntegrationResourceTypeSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

function normalizeResourceAction(raw: string): IntegrationResourceAction | null {
  const parsed = IntegrationResourceActionSchema.safeParse(raw.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

function toReadonlyCounts(
  source: MutableResourceCounts,
): IntegrationOperationRecord["resourceCounts"] {
  return {
    device: { ...source.device },
    model: { ...source.model },
    asset: { ...source.asset },
    "param-sync": { ...source["param-sync"] },
  };
}

function resolveStatus(input: {
  readonly successCount: number;
  readonly failedCount: number;
  readonly blockedCount: number;
  readonly error?: string | undefined;
}): IntegrationOperationRecord["status"] {
  if (input.error && input.successCount === 0 && input.failedCount > 0) return "failed";
  if (input.blockedCount > 0) return "blocked";
  if (input.successCount === 0 && input.failedCount === 0) return "noop";
  if (input.failedCount === 0) return "success";
  return "partial";
}

export function createIntegrationOperationTracker(
  input: IntegrationOperationTrackerInput,
): IntegrationOperationTracker {
  const resourceCounts = createEmptyResourceCounts();

  return {
    onResourceComplete(progress: ResourceProgress) {
      const resourceType = normalizeResourceType(progress.resourceType);
      if (!resourceType) return;

      const count = progress.count ?? 1;
      const bucket = resourceCounts[resourceType];
      bucket.total += count;

      const action = normalizeResourceAction(progress.action);
      if (action) bucket[action] += count;
      if (progress.status === "failed") bucket.failed += count;
    },

    finalize(finalizeInput: IntegrationOperationFinalizeInput): IntegrationOperationRecord {
      const completedAt = finalizeInput.completedAt ?? Date.now();
      const blockedCount = finalizeInput.blockedCount ?? 0;
      const targetId = input.targetId;
      const targetLabel = input.targetLabel;
      if (!targetId || !targetLabel) {
        throw new Error("Missing target identity for integration operation record.");
      }
      const status = resolveStatus({
        successCount: finalizeInput.successCount,
        failedCount: finalizeInput.failedCount,
        blockedCount,
        error: finalizeInput.error,
      });

      const record: IntegrationOperationRecord = {
        schemaVersion: 1,
        operationId: input.operationId,
        operationType: input.operationType,
        status,
        factoryName: input.factoryName,
        ...(input.templateId !== undefined ? { templateId: input.templateId } : {}),
        ...(input.assetId !== undefined ? { assetId: input.assetId } : {}),
        targetId,
        targetLabel,
        hostname: input.hostname,
        scope: [...input.scope],
        ...(input.instances !== undefined ? { instances: input.instances } : {}),
        successCount: finalizeInput.successCount,
        failedCount: finalizeInput.failedCount,
        blockedCount,
        startedAt: input.startedAt,
        completedAt,
        durationMs: Math.max(0, completedAt - input.startedAt),
        resourceCounts: toReadonlyCounts(resourceCounts),
        ...(finalizeInput.error ? { error: finalizeInput.error } : {}),
      };

      return IntegrationOperationRecordSchema.parse(record);
    },
  };
}

async function trimOperationsFile(maxEntries: number): Promise<void> {
  const path = operationsFilePath();
  const text = await Bun.file(path).text();
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length <= maxEntries) return;

  const trimmed = `${lines.slice(lines.length - maxEntries).join("\n")}\n`;
  await Bun.write(path, trimmed, { mode: OPERATIONS_FILE_MODE });
  try {
    await chmod(path, OPERATIONS_FILE_MODE);
  } catch {
    // Best effort hardening; platform may reject chmod.
  }
}

export async function appendIntegrationOperation(
  record: IntegrationOperationRecord,
): Promise<void> {
  const parsed = IntegrationOperationRecordSchema.parse(record);
  const line = `${JSON.stringify(parsed)}\n`;

  await nextWrite(async () => {
    await ensureIntegrationsDir();
    const path = operationsFilePath();
    await appendFile(path, line, { encoding: "utf8", mode: OPERATIONS_FILE_MODE });
    try {
      await chmod(path, OPERATIONS_FILE_MODE);
    } catch {
      // Best effort hardening; platform may reject chmod.
    }
    await trimOperationsFile(MAX_OPERATION_ENTRIES);
  });
}

function parseOperationsFile(text: string): IntegrationOperationRecord[] {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const records: IntegrationOperationRecord[] = [];
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    const result = IntegrationOperationRecordSchema.safeParse(parsed);
    if (result.success) records.push(result.data);
  }
  return records;
}

function sortNewestFirst(a: IntegrationOperationRecord, b: IntegrationOperationRecord): number {
  if (a.completedAt !== b.completedAt) return b.completedAt - a.completedAt;
  if (a.startedAt !== b.startedAt) return b.startedAt - a.startedAt;
  return b.operationId.localeCompare(a.operationId);
}

export async function listIntegrationOperations(
  query: IntegrationOperationsQuery = {},
): Promise<IntegrationOperationsPage> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 500);
  const offsetRaw = query.offset ?? 0;
  const offset = Number.isFinite(offsetRaw)
    ? Math.min(Math.max(Math.trunc(offsetRaw), 0), MAX_OPERATION_ENTRIES)
    : 0;

  let text = "";
  try {
    text = await Bun.file(operationsFilePath()).text();
  } catch {
    return { operations: [], total: 0, hasMore: false };
  }

  const allRecords = parseOperationsFile(text).sort(sortNewestFirst);
  const filtered = allRecords.filter((record) => {
    if (query.type && record.operationType !== query.type) return false;
    const targetId = query.targetId;
    if (targetId && record.targetId !== targetId) return false;
    if (query.templateId && record.templateId !== query.templateId) return false;
    if (query.assetId && record.assetId !== query.assetId) return false;
    return true;
  });

  const total = filtered.length;
  const operations = filtered.slice(offset, offset + limit);
  const hasMore = offset + operations.length < total;
  return { operations, total, hasMore };
}
