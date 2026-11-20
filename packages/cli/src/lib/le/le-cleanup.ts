/**
 * LE Cleanup reconciler.
 *
 * Discovers Miravo-managed resources and deletes them in
 * reverse dependency order: assets → models → devices.
 */

import { MiravoError } from "@miravo/shared";
import { isOperationAbort } from "./le-abort.ts";
import type { ResourceProgress } from "./le-apply.ts";
import {
  type CleanupScopeOptions,
  isStandaloneModelOf,
  matchesCleanupFilters,
  ownedByCleanup,
} from "./le-cleanup-scope.ts";
import {
  isRetryableLEError,
  LE_ENTRY_RETRY_DELAYS_MS,
  preserveRetryableLECause,
} from "./le-client.ts";
import { formatThrownError, pMap } from "./le-concurrency.ts";
import type { LEDevice, LEDeviceHub } from "./le-devicehub.ts";
import type { LEDigitalTwins, LEInstance, LEModel } from "./le-digital-twins.ts";
import { parseDeviceMarkers, parseDTMarkers } from "./le-markers.ts";
import type { ApplyPlan, ApplyScope, PlanEntry } from "./le-plan.ts";

/** Max concurrent LE API calls during cleanup discovery. Tuned for edge devices. */
const LE_CLEANUP_CONCURRENCY = 5;

interface CleanupOptions extends CleanupScopeOptions {
  readonly targetHost: string;
  readonly scope: readonly ApplyScope[];
  readonly dryRun: boolean;
  readonly onProgress?: ((msg: string) => void) | undefined;
  readonly onResourceComplete?: ((progress: ResourceProgress) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

interface CleanupResult {
  readonly plan: ApplyPlan;
  readonly deleted: number;
  readonly failed: number;
  readonly failedEntries: readonly { entry: PlanEntry; error: string }[];
  readonly error?: string | undefined;
}

interface CleanupSnapshot {
  readonly deviceById: Map<string, LEDevice>;
  readonly modelById: Map<string, LEModel>;
  readonly instanceById: Map<string, LEInstance>;
  readonly deviceByName: Map<string, LEDevice[]>;
  readonly modelByName: Map<string, LEModel[]>;
  readonly instanceByName: Map<string, LEInstance[]>;
}

interface CleanupPlanResult {
  readonly plan: ApplyPlan;
  readonly snapshot: CleanupSnapshot;
}

function indexByName<T extends { Name: string }>(items: readonly T[]): Map<string, T[]> {
  const byName = new Map<string, T[]>();
  for (const item of items) {
    const existing = byName.get(item.Name);
    if (existing) {
      existing.push(item);
    } else {
      byName.set(item.Name, [item]);
    }
  }
  return byName;
}

function unknownOwnershipBlocker(
  resourceType: "model" | "asset",
  name: string,
  resourceId: string,
): PlanEntry {
  return {
    action: "blocked",
    resourceType,
    name,
    resourceId,
    blockReason: `could not read ownership markers for ${resourceType} "${name}", so it is not deleted. Fix: check LE connectivity and permissions, then retry cleanup.`,
  };
}

/** Build a cleanup plan by discovering managed resources. */
export async function buildCleanupPlan(
  hub: LEDeviceHub,
  dt: LEDigitalTwins,
  opts: CleanupOptions,
): Promise<CleanupPlanResult> {
  const operationOptions = opts.signal ? { signal: opts.signal } : undefined;
  const scope = opts.scope;

  const needModels = scope.includes("models");
  const needDevices = scope.includes("devices");
  const needAssets = scope.includes("assets");
  const fetchModels = needModels || needAssets;
  const readInstanceMarkers = needAssets || (needModels && opts.assetId !== undefined);

  const [models, devices, assets] = await Promise.all([
    fetchModels ? dt.listModels(operationOptions) : ([] as readonly LEModel[]),
    needDevices ? hub.listDevices(operationOptions) : ([] as readonly LEDevice[]),
    needAssets || needModels
      ? dt.listInstances(undefined, operationOptions).catch((err): readonly LEInstance[] => {
          if (isOperationAbort(err, opts.signal)) throw err;
          if (!needAssets) return [];
          throw preserveRetryableLECause(
            new MiravoError(
              "Failed to list LE DT instances; cleanup is incomplete.",
              "Check LE connectivity and permissions; retry cleanup.",
            ),
            err,
          );
        })
      : ([] as readonly LEInstance[]),
  ]);

  const managedModelIds = new Set<string>();
  const modelEntries: PlanEntry[] = [];
  const modelById = new Map(models.map((m) => [m.ID, m]));

  function includeManagedModel(model: LEModel): void {
    if (managedModelIds.has(model.ID)) return;
    managedModelIds.add(model.ID);
    if (!needModels) return;
    if (!matchesCleanupFilters(undefined, opts.filters)) return;
    modelEntries.push({
      action: "delete",
      resourceType: "model",
      name: model.Name,
      resourceId: model.ID,
      detail: `(id: ${model.ID})`,
    });
  }

  // Discover model + asset markers in a single concurrent pass (shared pool).
  // Both hit the same DT ListStaticAttributes endpoint, so a shared concurrency
  // limit avoids overloading the edge device.
  const modelMarkersById = new Map<string, ReturnType<typeof parseDTMarkers>>();
  const instanceMarkersById = new Map<string, ReturnType<typeof parseDTMarkers>>();
  const unknownModelIds = new Set<string>();
  const unknownInstanceIds = new Set<string>();

  type MarkerQuery =
    | { readonly kind: "model"; readonly entity: LEModel }
    | { readonly kind: "asset"; readonly entity: LEInstance };

  const markerQueries: MarkerQuery[] = [
    ...models.map((m): MarkerQuery => ({ kind: "model", entity: m })),
    ...(readInstanceMarkers ? assets.map((i): MarkerQuery => ({ kind: "asset", entity: i })) : []),
  ];

  await pMap(
    markerQueries,
    async (q) => {
      const id = q.entity.ID;
      const target = q.kind === "model" ? modelMarkersById : instanceMarkersById;
      try {
        const attrs = await dt.listStaticAttributes(
          q.kind === "model" ? { modelId: id } : { instanceId: id },
          operationOptions,
        );
        target.set(id, parseDTMarkers(attrs));
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        (q.kind === "model" ? unknownModelIds : unknownInstanceIds).add(id);
      }
    },
    { concurrency: LE_CLEANUP_CONCURRENCY, ...(opts.signal ? { signal: opts.signal } : {}) },
  );

  for (const model of models) {
    const markers = modelMarkersById.get(model.ID);
    if (!markers) continue;
    if (opts.assetId !== undefined || !ownedByCleanup({ ...markers, assetId: undefined }, opts))
      continue;
    includeManagedModel(model);
  }

  if (opts.assetId !== undefined) {
    for (const inst of assets) {
      const markers = instanceMarkersById.get(inst.ID);
      if (!markers || !ownedByCleanup(markers, opts)) continue;
      const model = modelById.get(inst.ModelID);
      if (model && isStandaloneModelOf(modelMarkersById.get(model.ID), opts)) {
        includeManagedModel(model);
      }
    }
  }

  const instanceEntries: PlanEntry[] = [];
  if (needAssets) {
    for (const inst of assets) {
      if (unknownInstanceIds.has(inst.ID)) continue;
      const markers = instanceMarkersById.get(inst.ID);
      let include: boolean;
      if (markers) {
        include = ownedByCleanup(markers, opts);
      } else {
        include = opts.assetId === undefined && managedModelIds.has(inst.ModelID);
      }
      if (!include) continue;
      if (!matchesCleanupFilters(markers, opts.filters)) {
        if (!markers && (opts.filters.asset || opts.filters.area || opts.filters.line)) {
          opts.onProgress?.(
            `⚠ Warning: asset ${inst.Name} has no markers — cannot match cleanup filters, skipping.`,
          );
        }
        continue;
      }
      instanceEntries.push({
        action: "delete",
        resourceType: "asset",
        name: inst.Name,
        resourceId: inst.ID,
        detail: `(id: ${inst.ID})`,
      });
    }
  }

  // A model that still has instances outside this plan cannot be deleted by LE.
  // Report it up front instead of failing at execution.
  const plannedInstanceIds = new Set(instanceEntries.map((entry) => entry.resourceId));
  const checkedModelEntries = modelEntries.flatMap((entry): PlanEntry[] => {
    const remaining = assets.filter(
      (inst) => inst.ModelID === entry.resourceId && !plannedInstanceIds.has(inst.ID),
    );
    if (remaining.length === 0) return [entry];
    if (opts.assetId !== undefined) return [];
    const shown = remaining.slice(0, 5).map((inst) => inst.Name);
    const more =
      remaining.length > shown.length ? `, +${remaining.length - shown.length} more` : "";
    return [
      {
        action: "blocked",
        resourceType: "model",
        name: entry.name,
        resourceId: entry.resourceId,
        blockReason: `model "${entry.name}" is still used by ${remaining.length} DT instance(s) (${shown.join(", ")}${more}). Fix: remove the instances first. Add "assets" to --scope (or omit --scope), then retry.`,
      },
    ];
  });

  const unknownOwnershipEntries: PlanEntry[] = [
    ...(needModels ? models.filter((m) => unknownModelIds.has(m.ID)) : []).map(
      (m): PlanEntry => unknownOwnershipBlocker("model", m.Name, m.ID),
    ),
    ...(needAssets ? assets.filter((i) => unknownInstanceIds.has(i.ID)) : []).map(
      (i): PlanEntry => unknownOwnershipBlocker("asset", i.Name, i.ID),
    ),
  ];

  const entries: PlanEntry[] = [
    ...instanceEntries,
    ...checkedModelEntries,
    ...unknownOwnershipEntries,
  ];

  if (needDevices) {
    for (const device of devices) {
      const markers = parseDeviceMarkers(device.MetaData);
      if (!markers || !ownedByCleanup(markers, opts)) continue;
      if (!matchesCleanupFilters(markers, opts.filters)) continue;
      entries.push({
        action: "delete",
        resourceType: "device",
        name: device.Name,
        resourceId: device.ID,
        detail: `(id: ${device.ID})`,
      });
    }
  }

  const plan: ApplyPlan = {
    sourceMode: opts.allManaged ? "managed" : "static",
    targetHost: opts.targetHost,
    sourceHostname: undefined,
    scope: [...opts.scope],
    filters: opts.filters,
    entries,
  };

  return {
    plan,
    snapshot: {
      deviceById: new Map(devices.map((d) => [d.ID, d])),
      modelById: new Map(models.map((m) => [m.ID, m])),
      instanceById: new Map(assets.map((i) => [i.ID, i])),
      deviceByName: indexByName(devices),
      modelByName: indexByName(models),
      instanceByName: indexByName(assets),
    },
  };
}

/** Execute cleanup using the snapshot from plan building (no re-fetch). */
export async function executeCleanup(
  hub: LEDeviceHub,
  dt: LEDigitalTwins,
  { plan, snapshot }: CleanupPlanResult,
  opts: CleanupOptions,
): Promise<CleanupResult> {
  const log = opts.onProgress ?? (() => {});
  const onResource = opts.onResourceComplete;
  const operationOptions = opts.signal ? { signal: opts.signal } : undefined;
  let deleted = 0;

  const phaseTotals = new Map<string, number>();
  const phaseCounters = new Map<string, number>();
  for (const entry of plan.entries) {
    phaseTotals.set(entry.resourceType, (phaseTotals.get(entry.resourceType) ?? 0) + 1);
  }

  function emitProgress(
    phase: string,
    name: string,
    status: "success" | "failed",
    error?: string,
    count?: number,
  ): void {
    const idx = (phaseCounters.get(phase) ?? 0) + 1;
    phaseCounters.set(phase, idx);
    onResource?.({
      phase,
      resourceType: phase,
      name,
      action: "delete",
      status,
      error,
      index: idx,
      of: phaseTotals.get(phase) ?? 0,
      count,
    });
  }

  const { deviceById, modelById, instanceById, deviceByName, modelByName, instanceByName } =
    snapshot;

  function resolveAsset(entry: PlanEntry): LEInstance | undefined {
    if (entry.resourceId) return instanceById.get(entry.resourceId);
    const matches = instanceByName.get(entry.name) ?? [];
    return matches[0];
  }

  function resolveModel(entry: PlanEntry): LEModel | undefined {
    if (entry.resourceId) return modelById.get(entry.resourceId);
    const matches = modelByName.get(entry.name) ?? [];
    return matches[0];
  }

  function resolveDevice(entry: PlanEntry): LEDevice | undefined {
    if (entry.resourceId) return deviceById.get(entry.resourceId);
    const matches = deviceByName.get(entry.name) ?? [];
    return matches[0];
  }

  const CLEANUP_ORDER = ["asset", "model", "device"] as const;
  type CleanupPhase = (typeof CLEANUP_ORDER)[number];
  const groups = new Map<CleanupPhase, PlanEntry[]>();
  for (const entry of plan.entries) {
    if (entry.resourceType === "param-sync") continue;
    const phase = entry.resourceType as CleanupPhase;
    const list = groups.get(phase) ?? [];
    list.push(entry);
    groups.set(phase, list);
  }

  const failedEntries: { entry: PlanEntry; error: string }[] = [];

  async function deleteEntry(entry: PlanEntry): Promise<void> {
    switch (entry.resourceType) {
      case "asset": {
        const inst = resolveAsset(entry);
        if (!inst) {
          log(`  SKIP asset ${entry.name} (not found)`);
          return;
        }
        await dt.deleteInstance(inst.ID, operationOptions);
        log(`✓ DELETE DT instance ${entry.name}`);
        deleted++;
        emitProgress("asset", entry.name, "success");
        break;
      }
      case "model": {
        const model = resolveModel(entry);
        if (!model) {
          log(`  SKIP model ${entry.name} (not found)`);
          return;
        }
        await dt.deleteModel(model.ID, operationOptions);
        log(`✓ DELETE DT model ${entry.name}`);
        deleted++;
        emitProgress("model", entry.name, "success");
        break;
      }
      case "device": {
        const device = resolveDevice(entry);
        if (!device) {
          log(`  SKIP device ${entry.name} (not found)`);
          return;
        }
        await hub.deleteDevices([device.ID], operationOptions);
        log(`✓ DELETE device ${entry.name}`);
        deleted++;
        emitProgress("device", entry.name, "success");
        break;
      }
    }
  }

  async function deleteWithRetry(entry: PlanEntry): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await deleteEntry(entry);
        return;
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        const delay = LE_ENTRY_RETRY_DELAYS_MS[attempt];
        if (delay === undefined || !isRetryableLEError(err)) throw err;
        log(
          `↻ DELETE ${entry.resourceType} ${entry.name} — transient (attempt ${attempt + 1}/${LE_ENTRY_RETRY_DELAYS_MS.length + 1}): ${formatThrownError(err)}`,
        );
        await Bun.sleep(delay);
      }
    }
  }

  for (const phase of CLEANUP_ORDER) {
    const entries = groups.get(phase);
    if (!entries?.length) continue;
    if (opts.signal?.aborted) break;

    await pMap(
      entries,
      async (entry) => {
        if (entry.action === "blocked") {
          const msg = entry.blockReason ?? "Resource is blocked";
          log(`✗ DELETE ${entry.resourceType} ${entry.name} — ${msg}`);
          emitProgress(entry.resourceType, entry.name, "failed", msg);
          failedEntries.push({ entry, error: msg });
          return;
        }
        try {
          await deleteWithRetry(entry);
        } catch (err) {
          if (isOperationAbort(err, opts.signal)) throw err;
          const msg = formatThrownError(err);
          log(`✗ DELETE ${entry.resourceType} ${entry.name} — ${msg}`);
          emitProgress(entry.resourceType, entry.name, "failed", msg);
          failedEntries.push({ entry, error: msg });
        }
      },
      { concurrency: LE_CLEANUP_CONCURRENCY, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
  }

  return {
    plan,
    deleted,
    failed: failedEntries.length,
    failedEntries,
    error: failedEntries[0]?.error,
  };
}
