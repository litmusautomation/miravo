import { chmod, mkdir, rename, unlink } from "node:fs/promises";
import { resolveMiravoHome } from "@miravo/core";
import type { IntegrationExposedPorts } from "@miravo/shared";
import { IntegrationExposedPortsSchema, MiravoError } from "@miravo/shared";
import { z } from "zod";

export interface LETarget {
  readonly id: string;
  readonly integrationId: string;
  readonly label: string;
  readonly hostname: string;
  readonly apiToken: string;
  readonly sourceHostname: string;
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
  readonly lastUsedAt?: number | undefined;
}

export const DEFAULT_INTEGRATION_ID = "litmus-edge";

const LETargetSchema = z.object({
  id: z.string(),
  integrationId: z.string().min(1).default(DEFAULT_INTEGRATION_ID),
  label: z.string(),
  hostname: z.string(),
  apiToken: z.string(),
  sourceHostname: z.string(),
  exposedPorts: IntegrationExposedPortsSchema.optional(),
  lastUsedAt: z.number().optional(),
});

const IntegrationsFileSchema = z.object({ targets: z.array(LETargetSchema) });

const INTEGRATIONS_DIR_MODE = 0o700;
const INTEGRATIONS_FILE_MODE = 0o600;
let targetWriteQueue: Promise<void> = Promise.resolve();

export function integrationsDirPath(): string {
  return `${resolveMiravoHome()}/integrations`;
}

export function targetsFilePath(): string {
  return `${integrationsDirPath()}/targets.json`;
}

export function operationsFilePath(): string {
  return `${integrationsDirPath()}/operations.jsonl`;
}

export async function ensureIntegrationsDir(): Promise<void> {
  const dir = integrationsDirPath();
  await mkdir(dir, { recursive: true, mode: INTEGRATIONS_DIR_MODE });
  try {
    await chmod(dir, INTEGRATIONS_DIR_MODE);
  } catch {
    // Best effort hardening; platform may reject chmod.
  }
}

export async function loadTargets(): Promise<readonly LETarget[]> {
  try {
    const raw: unknown = await Bun.file(targetsFilePath()).json();
    const result = IntegrationsFileSchema.safeParse(raw);
    if (!result.success) return [];
    return [...result.data.targets].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  } catch {
    return [];
  }
}

async function writeTargets(targets: readonly LETarget[]): Promise<void> {
  const filePath = targetsFilePath();
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await ensureIntegrationsDir();
  try {
    await Bun.write(tempPath, JSON.stringify({ targets }, null, 2), {
      mode: INTEGRATIONS_FILE_MODE,
    });
    await chmod(tempPath, INTEGRATIONS_FILE_MODE).catch(() => {});
    await rename(tempPath, filePath);
    await chmod(filePath, INTEGRATIONS_FILE_MODE).catch(() => {});
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

function nextTargetWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = targetWriteQueue.then(task, task);
  targetWriteQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function normalizeTargetLabel(label: string): string {
  return label.toLowerCase().trim();
}

function assertUniqueTargetLabel(
  label: string,
  targets: readonly LETarget[],
  existingId?: string,
): void {
  const normalized = normalizeTargetLabel(label);
  const duplicate = targets.find(
    (target) => target.id !== existingId && normalizeTargetLabel(target.label) === normalized,
  );
  if (!duplicate) return;
  throw new MiravoError(
    `Duplicate target label '${label.trim()}'.`,
    "Pick a different label or remove the existing target.",
  );
}

export async function getTarget(id: string): Promise<LETarget | undefined> {
  const targets = await loadTargets();
  return targets.find((target) => target.id === id);
}

export async function addTarget(target: Omit<LETarget, "id">): Promise<LETarget> {
  return nextTargetWrite(async () => {
    const targets = await loadTargets();
    assertUniqueTargetLabel(target.label, targets);
    const created: LETarget = {
      id: crypto.randomUUID(),
      ...target,
      integrationId: target.integrationId || DEFAULT_INTEGRATION_ID,
    };
    await writeTargets([...targets, created]);
    return created;
  });
}

export async function updateTarget(
  id: string,
  update: {
    readonly integrationId?: string | undefined;
    readonly label?: string | undefined;
    readonly hostname?: string | undefined;
    readonly apiToken?: string | undefined;
    readonly sourceHostname?: string | undefined;
    readonly exposedPorts?: IntegrationExposedPorts | undefined;
    readonly lastUsedAt?: number | undefined;
  },
): Promise<LETarget | undefined> {
  return nextTargetWrite(async () => {
    const targets = await loadTargets();
    const index = targets.findIndex((target) => target.id === id);
    const existing = targets[index];
    if (!existing) return undefined;
    if (update.label !== undefined) {
      assertUniqueTargetLabel(update.label, targets, id);
    }
    const updated: LETarget = {
      id: existing.id,
      integrationId: update.integrationId ?? existing.integrationId,
      label: update.label ?? existing.label,
      hostname: update.hostname ?? existing.hostname,
      apiToken: update.apiToken ?? existing.apiToken,
      sourceHostname: update.sourceHostname ?? existing.sourceHostname,
      exposedPorts: update.exposedPorts ?? existing.exposedPorts,
      lastUsedAt: update.lastUsedAt ?? existing.lastUsedAt,
    };
    const next = [...targets];
    next[index] = updated;
    await writeTargets(next);
    return updated;
  });
}

/** Update lastUsedAt and optionally remember exposed ports (fire-and-forget safe). */
export async function touchTarget(
  id: string,
  exposedPorts?: IntegrationExposedPorts,
): Promise<void> {
  await updateTarget(id, { lastUsedAt: Date.now(), exposedPorts });
}

export async function removeTarget(id: string): Promise<boolean> {
  return nextTargetWrite(async () => {
    const targets = await loadTargets();
    const filtered = targets.filter((target) => target.id !== id);
    if (filtered.length === targets.length) return false;
    await writeTargets(filtered);
    return true;
  });
}

/** Find a target by label (case-insensitive). */
export async function getTargetByLabel(label: string): Promise<LETarget | undefined> {
  const targets = await loadTargets();
  const lower = normalizeTargetLabel(label);
  return targets.find((target) => normalizeTargetLabel(target.label) === lower);
}

/** Find the first target (used as CLI default when no flags/env provided). */
export async function getDefaultTarget(): Promise<LETarget | undefined> {
  const targets = await loadTargets();
  return targets[0];
}
