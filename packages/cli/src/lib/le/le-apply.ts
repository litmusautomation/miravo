import { isRecord, MiravoError, type MiravoTemplate, type ProtocolName } from "@miravo/shared";
import { isOperationAbort } from "./le-abort.ts";
import {
  isRetryableLEError,
  LE_ENTRY_RETRY_DELAYS_MS,
  preserveRetryableLECause,
} from "./le-client.ts";
import { formatThrownError, pMap } from "./le-concurrency.ts";
import type { LEDevice, LEDeviceHub, LEItem, LEItemOutput, LERegister } from "./le-devicehub.ts";
import { keepDeclaredProperties } from "./le-devicehub-properties.ts";
import type { LEDigitalTwins, LEInstance, LEModel } from "./le-digital-twins.ts";
import { getDriverName } from "./le-drivers.ts";
import { formatEndpoint } from "./le-endpoint.ts";
import {
  encodeDeviceMarkers,
  encodeDTInstanceEnvSlots,
  encodeDTInstanceMarkers,
  encodeMarkerOwner,
  type MarkerOwner,
  MIRAVO_MARKER_KEY,
  parseDeviceMarkers,
  parseDTMarkers,
  STANDALONE_TEMPLATE_ID,
} from "./le-markers.ts";
import type { ApplyPlan, ApplyScope, PlanEntry } from "./le-plan.ts";

/** Max concurrent LE API calls per execution phase. Tuned for edge devices. */
const LE_PHASE_CONCURRENCY = 5;
/**
 * OPC UA heal cycle.
 *
 * LE generates PKI files (session cert + private key) asynchronously when an
 * OPC UA device is created. The first `StartDevices` racing against this
 * write leaves the driver stopped with "Could not load certificate or
 * private key from PKI", and a plain re-`StartDevices` is a no-op
 * ("already started"). Driving the device through a Stop → wait → Start
 * cycle forces a fresh PKI load and reliably clears the race within a few
 * seconds.
 */
const OPCUA_HEAL_ATTEMPTS = 5;
const OPCUA_HEAL_GRACE_MS = 1_500;
const OPCUA_HEAL_CYCLE_MS = 3_000;
const OPCUA_PKI_ERROR_FRAGMENT = "Could not load certificate or private key from PKI";

function normalizeScopeDeps(scope: readonly ApplyScope[]): readonly ApplyScope[] {
  const set = new Set(scope);
  if (set.has("assets")) set.add("models");
  return [...set];
}

// --- Desired state types ---

export interface DesiredDevice {
  readonly assetId: string;
  readonly modelName: string;
  readonly protocol: ProtocolName;
  readonly deviceName: string;
  readonly browsePath: string;
  readonly endpoint: { host: string; port: number };
  readonly properties: readonly LEItem[];
  readonly tags: readonly DesiredTag[];
}

export interface DesiredTag {
  readonly name: string;
  readonly tagName: string;
  readonly valueType: string;
  readonly properties: readonly LEItem[];
  readonly description?: string | undefined;
  readonly unsPath: string;
  readonly access: string;
  readonly unit?: string | undefined;
  readonly euRange?: readonly [number, number] | undefined;
}

export interface DesiredModel {
  readonly name: string;
  readonly leDtJson: unknown;
}

export interface DesiredAsset {
  readonly assetId: string;
  readonly modelName: string;
  readonly dtInstanceName: string;
  readonly dtModelName: string;
  readonly boundDeviceName: string;
  readonly browsePath: string;
  readonly areaName: string;
  readonly lineName: string;
}

export interface ResourceProgress {
  readonly phase: string;
  readonly resourceType: string;
  readonly name: string;
  readonly action: string;
  readonly status: "success" | "failed";
  readonly error?: string | undefined;
  readonly index: number;
  readonly of: number;
  readonly count?: number | undefined;
}

export interface ApplyOptions {
  readonly miravoId: string;
  readonly templateId: string;
  readonly targetHost: string;
  readonly sourceHostname: string | undefined;
  readonly scope: readonly ApplyScope[];
  readonly filters: {
    readonly area?: string | undefined;
    readonly line?: string | undefined;
    readonly asset?: string | undefined;
  };
  readonly ifUnmanaged: "fail" | "skip";
  readonly dryRun: boolean;
  readonly onProgress?: ((msg: string) => void) | undefined;
  readonly onResourceComplete?: ((progress: ResourceProgress) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ApplyDesiredState {
  readonly template?: MiravoTemplate | undefined;
  readonly devices: readonly DesiredDevice[];
  readonly models: readonly DesiredModel[];
  readonly assets: readonly DesiredAsset[];
}

interface LESnapshot {
  readonly deviceByName: Map<string, LEDevice>;
  readonly modelsByName: Map<string, LEModel[]>;
  readonly instanceByName: Map<string, LEInstance>;
  readonly driverIdByProtocol: Map<ProtocolName, string>;
}

interface PlanResult {
  readonly plan: ApplyPlan;
  readonly snapshot: LESnapshot;
}

function indexModelsByName(models: readonly LEModel[]): Map<string, LEModel[]> {
  const byName = new Map<string, LEModel[]>();
  for (const model of models) {
    const existing = byName.get(model.Name);
    if (existing) {
      existing.push(model);
    } else {
      byName.set(model.Name, [model]);
    }
  }
  return byName;
}

const LE_IMPORT_DATA_TYPE = new Map<string, string>([
  ["double", "number"],
  ["float", "number"],
  ["int32", "number"],
  ["uint16", "number"],
  ["uint32", "number"],
  ["bool", "boolean"],
  ["boolean", "boolean"],
  ["string", "string"],
  ["number", "number"],
  ["json", "json"],
  ["array", "array"],
]);

function sanitizeImportUnit(unit: string): string {
  return unit.replace(/[/^%]/g, "");
}

function normalizeImportDataType(dataType: unknown): unknown {
  if (typeof dataType !== "string") return dataType;
  return LE_IMPORT_DATA_TYPE.get(dataType.trim().toLowerCase()) ?? dataType;
}

const BINDINGS_KEY = "miravo_bindings_v1";

function bindingSignature(modelJson: unknown): string | undefined {
  const model = Array.isArray(modelJson) ? modelJson[0] : undefined;
  if (!isRecord(model) || !Array.isArray(model["dynamicAttributes"])) return undefined;
  const attrs = model["staticAttributes"];
  if (
    Array.isArray(attrs) &&
    attrs.some((attr) => isRecord(attr) && attr["key"] === BINDINGS_KEY)
  ) {
    throw new MiravoError(
      `Reserved twin key "${BINDINGS_KEY}".`,
      "Rename the property before applying.",
    );
  }
  const bindings = model["dynamicAttributes"].map((attr) => {
    if (!isRecord(attr)) throw new Error("Invalid twin attribute. Regenerate the LE plan.");
    return JSON.stringify([
      attr["name"],
      attr["topicExpression"],
      attr["unit"],
      attr["dataType"],
      attr["skipParentKey"],
    ]);
  });
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(bindings.sort())).digest("hex");
}

function resolveModelMarkersInImport(modelJson: unknown, owner: MarkerOwner): unknown {
  if (!Array.isArray(modelJson)) return modelJson;

  return modelJson.map((entry) => {
    if (!isRecord(entry)) return entry;
    const staticAttributes = entry["staticAttributes"];
    const dynamicAttributes = entry["dynamicAttributes"];

    const nextEntry: Record<string, unknown> = {
      ...entry,
    };

    if (Array.isArray(dynamicAttributes)) {
      nextEntry["dynamicAttributes"] = dynamicAttributes.map((attr) => {
        if (!isRecord(attr)) return attr;
        return {
          ...attr,
          unit: sanitizeImportUnit(String(attr["unit"] ?? "")),
          dataType: normalizeImportDataType(attr["dataType"]),
        };
      });
    }

    if (Array.isArray(staticAttributes)) {
      const resolved = staticAttributes.map((attr) => {
        if (!isRecord(attr) || attr["key"] !== MIRAVO_MARKER_KEY) return attr;
        return { ...attr, value: encodeMarkerOwner(owner) };
      });
      const marker = resolved.find((attr) => isRecord(attr) && attr["key"] === MIRAVO_MARKER_KEY);
      const signature = bindingSignature(modelJson);
      if (marker && signature) {
        resolved.push({ ...marker, id: crypto.randomUUID(), key: BINDINGS_KEY, value: signature });
      }
      nextEntry["staticAttributes"] = resolved;
    }

    return nextEntry;
  });
}

function buildTagMetaData(tag: DesiredTag, dev: DesiredDevice): LEItem[] {
  const meta: LEItem[] = [
    { Key: "uns_path", Value: tag.unsPath },
    { Key: "model", Value: dev.modelName },
    { Key: "asset", Value: dev.assetId },
    { Key: "access", Value: tag.access },
  ];
  if (tag.unit) meta.push({ Key: "unit", Value: tag.unit });
  if (tag.euRange) {
    meta.push(
      { Key: "eu_range_min", Value: String(tag.euRange[0]) },
      { Key: "eu_range_max", Value: String(tag.euRange[1]) },
    );
  }
  return meta;
}

function toInputItems(
  items: readonly { readonly Name: string; readonly Value: string }[],
): LEItem[] {
  return items.map((item) => ({ Key: item.Name, Value: item.Value }));
}

function buildRegisterCreateInput(
  deviceId: string,
  input: {
    readonly Name: string;
    readonly TagName: string;
    readonly ValueType: string;
    readonly Description: string;
    readonly Properties: readonly LEItem[];
    readonly MetaData?: readonly LEItem[];
  },
): Parameters<LEDeviceHub["createRegisters"]>[0][number] {
  return {
    DeviceID: deviceId,
    Name: input.Name,
    TagName: input.TagName,
    ValueType: input.ValueType,
    Properties: input.Properties,
    ...(input.MetaData ? { MetaData: input.MetaData } : {}),
    Description: input.Description,
  };
}

function buildDesiredRegisterInputs(
  dev: DesiredDevice,
  deviceId: string,
): Parameters<LEDeviceHub["createRegisters"]>[0] {
  return dev.tags.map((tag) =>
    buildRegisterCreateInput(deviceId, {
      Name: tag.name,
      TagName: tag.tagName,
      ValueType: tag.valueType,
      Properties: tag.properties as LEItem[],
      Description: tag.description ?? "",
      MetaData: buildTagMetaData(tag, dev),
    }),
  );
}

function buildRegisterInputsFromExisting(
  deviceId: string,
  regs: readonly {
    readonly Name: string;
    readonly TagName: string;
    readonly ValueType: string;
    readonly Description: string;
    readonly Properties: readonly { readonly Name: string; readonly Value: string }[];
    readonly MetaData: readonly { readonly Name: string; readonly Value: string }[];
  }[],
): Parameters<LEDeviceHub["createRegisters"]>[0] {
  return regs.map((reg) =>
    buildRegisterCreateInput(deviceId, {
      Name: reg.Name,
      TagName: reg.TagName,
      ValueType: reg.ValueType,
      Properties: toInputItems(reg.Properties),
      MetaData: toInputItems(reg.MetaData),
      Description: reg.Description,
    }),
  );
}

/** Every desired item is present on LE with the same value; LE-added defaults are ignored. */
function itemsMatch(desired: readonly LEItem[], current: readonly LEItemOutput[]): boolean {
  const byName = new Map(current.map((item) => [item.Name, item.Value]));
  return desired.every((item) => byName.get(item.Key) === item.Value);
}

async function fitDevicesToDrivers(
  hub: LEDeviceHub,
  devices: readonly DesiredDevice[],
  opts: ApplyOptions,
): Promise<readonly DesiredDevice[]> {
  if (devices.length === 0) return devices;
  let declared: ReadonlyMap<string, ReadonlySet<string>>;
  try {
    declared = await hub.listDriverPropertyNames(opts.signal ? { signal: opts.signal } : {});
  } catch (err) {
    if (isOperationAbort(err, opts.signal) || isRetryableLEError(err)) throw err;
    return devices;
  }
  return devices.map((dev) => ({
    ...dev,
    properties: keepDeclaredProperties(dev.properties, declared.get(getDriverName(dev.protocol))),
  }));
}

function deviceDescription(dev: DesiredDevice): string {
  return `Miravo managed: ${dev.assetId}`;
}

function deviceMarkers(dev: DesiredDevice, owner: MarkerOwner): LEItem[] {
  return encodeDeviceMarkers({
    miravoId: owner.miravoId,
    templateId: owner.templateId,
    assetId: dev.assetId,
    unsPath: dev.browsePath,
  });
}

function deviceUnchanged(
  dev: DesiredDevice,
  existing: LEDevice,
  registers: readonly LERegister[],
  owner: MarkerOwner,
): boolean {
  if (!itemsMatch(dev.properties, existing.Properties)) return false;
  if (!itemsMatch(deviceMarkers(dev, owner), existing.MetaData)) return false;
  if (registers.length !== dev.tags.length) return false;
  const registerByTag = new Map(registers.map((reg) => [reg.TagName, reg]));
  return dev.tags.every((tag) => {
    const reg = registerByTag.get(tag.tagName);
    return (
      reg !== undefined &&
      reg.Name === tag.name &&
      reg.ValueType === tag.valueType &&
      reg.Description === (tag.description ?? "") &&
      itemsMatch(tag.properties, reg.Properties) &&
      itemsMatch(buildTagMetaData(tag, dev), reg.MetaData)
    );
  });
}

function buildInstanceMarkers(
  inst: DesiredAsset,
  owner: MarkerOwner,
  template: MiravoTemplate | undefined,
): LEItem[] {
  return [
    ...encodeDTInstanceMarkers({
      miravoId: owner.miravoId,
      templateId: owner.templateId,
      assetId: inst.assetId,
      unsPath: inst.browsePath,
    }),
    ...encodeDTInstanceEnvSlots(template, {
      areaName: inst.areaName,
      lineName: inst.lineName,
      assetId: inst.assetId,
    }),
  ];
}

function instanceTopic(modelName: string, instanceName: string): string {
  return `digitaltwins.${modelName}.${instanceName}`;
}

function foreignOwnerBlockReason(
  kind: "device" | "DT instance",
  name: string,
  markers: MarkerOwner,
  opts: Pick<ApplyOptions, "miravoId" | "templateId" | "targetHost">,
): string | undefined {
  const where = `${kind} "${name}" on target "${opts.targetHost}"`;
  if (markers.miravoId !== opts.miravoId) {
    const owner =
      markers.templateId === STANDALONE_TEMPLATE_ID
        ? `standalone asset "${markers.assetId ?? name}"`
        : `template "${markers.templateId}"`;
    return `${where} belongs to ${owner} of another Miravo instance (id ${markers.miravoId}). Fix: clean up ${owner} on that instance, or clean up ${owner} across all Miravo instances (--all-instances), or rename the asset or template so the LE names differ.`;
  }
  if (markers.templateId !== opts.templateId) {
    return `${where} belongs to template "${markers.templateId}". Fix: clean it up with that template first, or rename the asset so the LE names differ.`;
  }
  return undefined;
}

const UNCHANGED_DETAIL = "(unchanged)";

const DT_INSTANCE_INTERVAL = 1;

// --- Plan builder ---

export async function buildApplyPlan(
  hub: LEDeviceHub,
  dt: LEDigitalTwins,
  desired: ApplyDesiredState,
  opts: ApplyOptions,
): Promise<PlanResult> {
  const operationOptions = opts.signal ? { signal: opts.signal } : undefined;
  const entries: PlanEntry[] = [];
  const scope = normalizeScopeDeps(opts.scope);

  const needDevices = scope.includes("devices");
  const needModels = scope.includes("models");
  const needAssets = scope.includes("assets");

  const [existingDevices, existingModels, existingInstances] = await Promise.all([
    needDevices ? hub.listDevices(operationOptions) : ([] as readonly LEDevice[]),
    needModels ? dt.listModels(operationOptions) : ([] as readonly LEModel[]),
    needAssets
      ? dt.listInstances(undefined, operationOptions).catch((err): readonly LEInstance[] => {
          if (isOperationAbort(err, opts.signal)) throw err;
          throw preserveRetryableLECause(
            new MiravoError(
              "Failed to list LE DT instances; cannot safely apply.",
              "Check LE connectivity and permissions; retry or use --dry-run.",
            ),
            err,
          );
        })
      : ([] as readonly LEInstance[]),
  ]);

  const deviceByName = new Map(existingDevices.map((d) => [d.Name, d]));
  const modelsByName = indexModelsByName(existingModels);
  const instanceByName = new Map(existingInstances.map((i) => [i.Name, i]));

  // One driver per protocol: devices are created with it, and a device whose DriverID differs
  // changed protocol (DriverID is immutable, so it is replaced).
  const driverCache = new Map<ProtocolName, string>();
  if (needDevices) {
    for (const protocol of new Set(desired.devices.map((dev) => dev.protocol))) {
      try {
        const driver = await hub.resolveDriverByName(getDriverName(protocol), operationOptions);
        driverCache.set(protocol, driver.ID);
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        if (isRetryableLEError(err)) throw err;
      }
    }
  }

  const unchangedDevices = new Set<string>();
  if (needDevices) {
    await pMap(
      await fitDevicesToDrivers(hub, desired.devices, opts),
      async (dev) => {
        const existing = deviceByName.get(dev.deviceName);
        if (!existing || !parseDeviceMarkers(existing.MetaData)) return;
        if (existing.DriverID !== driverCache.get(dev.protocol)) return;
        try {
          const registers = await hub.listRegisters(existing.ID, operationOptions);
          if (deviceUnchanged(dev, existing, registers, opts)) {
            unchangedDevices.add(dev.deviceName);
          }
        } catch (err) {
          if (isOperationAbort(err, opts.signal)) throw err;
        }
      },
      { concurrency: LE_PHASE_CONCURRENCY, ...(opts.signal ? { signal: opts.signal } : {}) },
    );
  }

  if (scope.includes("devices")) {
    for (const dev of desired.devices) {
      const prefixedName = dev.deviceName;
      const existing = deviceByName.get(prefixedName);

      const driverId = driverCache.get(dev.protocol);
      if (existing) {
        const existingMarkers = parseDeviceMarkers(existing.MetaData);
        if (!existingMarkers) {
          if (opts.ifUnmanaged === "fail") {
            entries.push({
              action: "blocked",
              resourceType: "device",
              name: prefixedName,
              protocol: dev.protocol,
              blockReason: `unmanaged device "${prefixedName}" already exists on LE`,
            });
            continue;
          }
          continue;
        }
        const foreign = foreignOwnerBlockReason("device", prefixedName, existingMarkers, opts);
        if (foreign) {
          entries.push({
            action: "blocked",
            resourceType: "device",
            name: prefixedName,
            protocol: dev.protocol,
            blockReason: foreign,
          });
          continue;
        }
      }
      if (driverId === undefined) {
        entries.push({
          action: "blocked",
          resourceType: "device",
          name: prefixedName,
          protocol: dev.protocol,
          blockReason: `LE driver "${getDriverName(dev.protocol)}" not found`,
        });
        continue;
      }
      if (existing) {
        // DriverID is immutable on update — replace the device if the protocol changed.
        if (existing.DriverID !== driverId) {
          entries.push({
            action: "replace",
            resourceType: "device",
            name: prefixedName,
            protocol: dev.protocol,
            endpoint: formatEndpoint(dev.endpoint),
          });
        } else {
          const unchanged = unchangedDevices.has(prefixedName);
          entries.push({
            action: unchanged ? "noop" : "update",
            resourceType: "device",
            name: prefixedName,
            protocol: dev.protocol,
            endpoint: formatEndpoint(dev.endpoint),
            ...(unchanged ? { detail: UNCHANGED_DETAIL } : {}),
          });
        }
      } else {
        entries.push({
          action: "create",
          resourceType: "device",
          name: prefixedName,
          protocol: dev.protocol,
          endpoint: formatEndpoint(dev.endpoint),
        });
      }
    }
  }

  if (scope.includes("models")) {
    for (const model of desired.models) {
      const dtName = model.name;
      const existing = modelsByName.get(dtName) ?? [];
      const signature = bindingSignature(model.leDtJson);
      if (existing.length === 1 && existing[0] && signature) {
        const attrs = await dt.listStaticAttributes({ modelId: existing[0].ID }, operationOptions);
        const stamps = attrs.filter((attr) => attr.Key === BINDINGS_KEY);
        if (stamps.length !== 1 || stamps[0]?.Value !== signature) {
          entries.push({
            action: "blocked",
            resourceType: "model",
            name: dtName,
            blockReason: `DT model "${dtName}" has different or unverifiable bindings. Review dependent instances, clean up the shared model and re-apply the full template.`,
          });
          continue;
        }
      }
      if (existing.length > 1) {
        const ids = existing.map((m) => m.ID).join(", ");
        entries.push({
          action: "blocked",
          resourceType: "model",
          name: dtName,
          blockReason: `duplicate DT models "${dtName}" exist on LE (ids: ${ids}); clean duplicates before apply`,
        });
      } else {
        entries.push({
          action: existing.length === 1 ? "noop" : "create",
          resourceType: "model",
          name: dtName,
          ...(existing.length === 1
            ? { detail: "(exists; cleanup and re-apply to change schema)" }
            : {}),
        });
      }
    }
  }

  if (scope.includes("assets")) {
    const existingInstancePairs = desired.assets
      .map((inst) => ({
        inst,
        existing: instanceByName.get(inst.dtInstanceName),
      }))
      .filter((p): p is typeof p & { existing: LEInstance } => p.existing !== undefined);

    const managedStatusMap = new Map<string, boolean | "unknown">();
    const foreignInstanceReasons = new Map<string, string>();
    const unchangedInstances = new Set<string>();
    const unchangedParamSyncs = new Set<string>();
    if (existingInstancePairs.length > 0) {
      await pMap(
        existingInstancePairs,
        async ({ inst, existing }) => {
          const dtInstName = inst.dtInstanceName;
          try {
            const attrs = await dt.listStaticAttributes(
              { instanceId: existing.ID },
              operationOptions,
            );
            const markers = parseDTMarkers(attrs);
            managedStatusMap.set(dtInstName, markers !== undefined);
            if (!markers) return;

            const foreign = foreignOwnerBlockReason("DT instance", dtInstName, markers, opts);
            if (foreign) {
              foreignInstanceReasons.set(dtInstName, foreign);
              return;
            }

            const leModels = modelsByName.get(inst.dtModelName) ?? [];
            const leModel = leModels.length === 1 ? leModels[0] : undefined;
            const attrByKey = new Map(attrs.map((attr) => [attr.Key, attr.Value]));
            if (
              leModel &&
              existing.ModelID === leModel.ID &&
              existing.Topic === instanceTopic(leModel.Name, dtInstName) &&
              existing.Interval === DT_INSTANCE_INTERVAL &&
              buildInstanceMarkers(inst, opts, desired.template).every(
                (marker) => attrByKey.get(marker.Key) === marker.Value,
              )
            ) {
              unchangedInstances.add(dtInstName);
            }
            const params = await dt
              .listParameters(existing.ID, operationOptions)
              .catch((err): readonly [] => {
                if (isOperationAbort(err, opts.signal)) throw err;
                return [];
              });
            if (params.some((p) => p.Name === "device" && p.Value === inst.boundDeviceName)) {
              unchangedParamSyncs.add(dtInstName);
            }
          } catch (err) {
            if (isOperationAbort(err, opts.signal)) throw err;
            opts.onProgress?.(
              `⚠ Warning: could not check managed status of asset ${dtInstName} — ownership unknown.`,
            );
            managedStatusMap.set(dtInstName, "unknown");
          }
        },
        { concurrency: LE_PHASE_CONCURRENCY, ...(opts.signal ? { signal: opts.signal } : {}) },
      );
    }

    for (const inst of desired.assets) {
      const dtInstName = inst.dtInstanceName;
      const existing = instanceByName.get(dtInstName);

      if (existing) {
        const managed = managedStatusMap.get(dtInstName) ?? "unknown";
        if (managed === "unknown") {
          if (opts.ifUnmanaged === "fail") {
            throw new MiravoError(
              `Cannot determine ownership of ${dtInstName}; refusing to update.`,
              "Verify LE permissions or pass --if-unmanaged=skip.",
            );
          }
          opts.onProgress?.(`Skipping asset ${dtInstName}: ownership unknown.`);
          continue;
        }
        if (!managed) {
          if (opts.ifUnmanaged === "fail") {
            entries.push({
              action: "blocked",
              resourceType: "asset",
              name: dtInstName,
              blockReason: `unmanaged asset "${dtInstName}" already exists on LE`,
            });
            continue;
          }
          continue;
        }
        const foreign = foreignInstanceReasons.get(dtInstName);
        if (foreign) {
          entries.push({
            action: "blocked",
            resourceType: "asset",
            name: dtInstName,
            blockReason: foreign,
          });
          continue;
        }
        const unchanged = unchangedInstances.has(dtInstName);
        entries.push({
          action: unchanged ? "noop" : "update",
          resourceType: "asset",
          name: dtInstName,
          ...(unchanged ? { detail: UNCHANGED_DETAIL } : {}),
        });
      } else {
        entries.push({ action: "create", resourceType: "asset", name: dtInstName });
      }

      const instEntry = entries[entries.length - 1];
      if (instEntry && instEntry.action !== "blocked") {
        const syncUnchanged = unchangedParamSyncs.has(dtInstName);
        entries.push({
          action: syncUnchanged
            ? "noop"
            : instEntry.action === "noop"
              ? "update"
              : instEntry.action,
          resourceType: "param-sync",
          name: dtInstName,
          detail: `device=${inst.boundDeviceName}${syncUnchanged ? ` ${UNCHANGED_DETAIL}` : ""}`,
        });
      }
    }
  }

  const plan: ApplyPlan = {
    sourceMode: "static",
    targetHost: opts.targetHost,
    sourceHostname: opts.sourceHostname,
    scope: [...scope],
    filters: opts.filters,
    entries,
  };

  return {
    plan,
    snapshot: { deviceByName, modelsByName, instanceByName, driverIdByProtocol: driverCache },
  };
}

interface ApplyResult {
  readonly plan: ApplyPlan;
  readonly applied: number;
  readonly failed: number;
  readonly failedEntries: readonly { entry: PlanEntry; error: string }[];
  readonly error?: string | undefined;
}

export async function executePlan(
  hub: LEDeviceHub,
  dt: LEDigitalTwins,
  plan: ApplyPlan,
  desired: ApplyDesiredState,
  opts: ApplyOptions,
  snapshot: LESnapshot,
): Promise<ApplyResult> {
  const blocked = plan.entries.find((entry) => entry.action === "blocked");
  if (blocked)
    throw new MiravoError(
      blocked.blockReason ?? `Apply blocked for ${blocked.name}.`,
      "Resolve the blocker and plan the apply again.",
    );
  const log = opts.onProgress ?? (() => {});
  const onResource = opts.onResourceComplete;
  const operationOptions = opts.signal ? { signal: opts.signal } : undefined;
  let applied = 0;
  let nonFatalFailures = 0;

  const phaseTotals = new Map<string, number>();
  const phaseCounters = new Map<string, number>();
  for (const entry of plan.entries) {
    phaseTotals.set(entry.resourceType, (phaseTotals.get(entry.resourceType) ?? 0) + 1);
  }

  function emitProgress(
    phase: string,
    name: string,
    action: string,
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
      action,
      status,
      error,
      index: idx,
      of: phaseTotals.get(phase) ?? 0,
      count,
    });
  }

  const { deviceByName, modelsByName, instanceByName, driverIdByProtocol } = snapshot;

  const devices = plan.entries.some((e) => e.resourceType === "device")
    ? await fitDevicesToDrivers(hub, desired.devices, opts)
    : desired.devices;
  const desiredDeviceByName = new Map(devices.map((d) => [d.deviceName, d]));
  const desiredModelByName = new Map(desired.models.map((m) => [m.name, m]));
  const desiredAssetByName = new Map(desired.assets.map((i) => [i.dtInstanceName, i]));

  function recordNonFatalFailure(msg: string): void {
    nonFatalFailures++;
    log(`⚠ Warning: ${msg}`);
  }

  async function cleanupCreatedDeviceIfPresent(
    desiredDevice: DesiredDevice,
    createdDeviceId: string | undefined,
  ): Promise<void> {
    if (createdDeviceId) {
      await hub.deleteDevices([createdDeviceId], operationOptions);
      return;
    }
    const devices = await hub.listDevices(operationOptions);
    const orphan = devices.find((device) => {
      const markers = parseDeviceMarkers(device.MetaData);
      return (
        device.Name === desiredDevice.deviceName &&
        markers?.miravoId === opts.miravoId &&
        markers.templateId === opts.templateId &&
        markers.assetId === desiredDevice.assetId &&
        device.DriverID === driverIdByProtocol.get(desiredDevice.protocol)
      );
    });
    if (!orphan) return;
    await hub.deleteDevices([orphan.ID], operationOptions);
  }

  /**
   * Run the OPC UA heal cycle and log a warning on failure rather than
   * throwing. The device's config is already committed on LE — driver
   * runtime state is a separate concern that should not undo committed work
   * (e.g., trigger a replace rollback that discards the user's intent).
   * Aborts still propagate so cancellation works.
   */
  async function healOrWarn(
    device: LEDevice,
    desiredDevice: DesiredDevice,
    entry: PlanEntry,
  ): Promise<void> {
    try {
      await ensureOpcuaDeviceRunning(device, desiredDevice, entry.action);
    } catch (err) {
      if (isOperationAbort(err, opts.signal)) throw err;
      log(
        `⚠ Warning: device "${desiredDevice.deviceName}" ${entry.action} applied but driver did not start cleanly — ${formatThrownError(err)}`,
      );
    }
  }

  async function ensureOpcuaDeviceRunning(
    device: LEDevice,
    desiredDevice: DesiredDevice,
    action: PlanEntry["action"],
  ): Promise<void> {
    if (desiredDevice.protocol !== "opcua") return;

    for (let attempt = 1; attempt <= OPCUA_HEAL_ATTEMPTS; attempt++) {
      // Retry: drive the driver through a known-stopped state so the next
      // start reloads PKI fresh. A plain re-start after a PKI failure is a
      // no-op ("already started") and never recovers.
      if (attempt > 1) {
        try {
          await hub.stopDevices([device.ID], operationOptions);
        } catch (err) {
          if (isOperationAbort(err, opts.signal)) throw err;
          // benign: "already stopped" / "not running" / "not found"
        }
        await Bun.sleep(OPCUA_HEAL_CYCLE_MS);
      }

      try {
        await hub.startDevices([device.ID], operationOptions);
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
      }

      // Driver init grace: PKI load + session attempt happen async after
      // StartDevices returns. Probe afterwards so a stopped driver can surface.
      await Bun.sleep(OPCUA_HEAL_GRACE_MS);

      // Liveness signal (matches setup.ts:354-357): DownloadDeviceLog returns
      // "not found" iff the driver is stopped. Any returned text — even an
      // empty string or a buffer that includes a historical PKI error from a
      // previous failed start — means the driver is currently running.
      try {
        await hub.downloadDeviceLog(device.ID, operationOptions);
        return;
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        const message = formatThrownError(err);
        if (message.toLowerCase().includes("not found")) {
          continue;
        }
        return;
      }
    }

    throw new MiravoError(
      `Device "${desiredDevice.deviceName}" ${action} succeeded but DeviceHub left the OPC UA driver stopped after ${OPCUA_HEAL_ATTEMPTS} stop/start cycles: ${OPCUA_PKI_ERROR_FRAGMENT}.`,
      "",
    );
  }

  function getSingleModelByName(name: string): LEModel | undefined {
    const matches = modelsByName.get(name) ?? [];
    if (matches.length === 0) return undefined;
    if (matches.length > 1) {
      const ids = matches.map((model) => model.ID).join(", ");
      throw new Error(`duplicate DT models "${name}" exist on LE (ids: ${ids})`);
    }
    return matches[0];
  }

  function reportNoop(entry: PlanEntry, label: string, count?: number): void {
    log(`✓ NOOP ${label} ${entry.name} ${UNCHANGED_DETAIL}`);
    emitProgress(entry.resourceType, entry.name, entry.action, "success", undefined, count);
  }

  const PHASE_ORDER = ["device", "model", "asset", "param-sync"] as const;
  type PhaseKey = (typeof PHASE_ORDER)[number];
  const groups = new Map<PhaseKey, PlanEntry[]>();
  for (const entry of plan.entries) {
    const list = groups.get(entry.resourceType) ?? [];
    list.push(entry);
    groups.set(entry.resourceType, list);
  }

  async function execDevice(entry: PlanEntry): Promise<void> {
    const dev = desiredDeviceByName.get(entry.name);
    if (!dev) throw new Error(`Desired device "${entry.name}" not found`);

    if (entry.action === "noop") {
      reportNoop(entry, `device [${dev.protocol}]`, dev.tags.length);
      return;
    }

    const markers = deviceMarkers(dev, opts);

    const existing = deviceByName.get(entry.name);

    if (existing && entry.action === "replace") {
      const driverId = driverIdByProtocol.get(dev.protocol);
      if (!driverId) throw new Error(`Driver for protocol "${dev.protocol}" not resolved`);

      const existingRegisters = await hub.listRegisters(existing.ID, operationOptions);
      const tempName = `${entry.name}__pending_${crypto.randomUUID().slice(0, 8)}`;
      const tempDevice = await hub.createDevice(
        {
          DriverID: driverId,
          Name: tempName,
          Properties: dev.properties as LEItem[],
          MetaData: markers,
          Description: deviceDescription(dev),
        },
        operationOptions,
      );

      try {
        await hub.createRegisters(buildDesiredRegisterInputs(dev, tempDevice.ID), operationOptions);
      } catch (err) {
        const msg = formatThrownError(err);
        try {
          await hub.deleteDevices([tempDevice.ID], operationOptions);
        } catch (cleanupErr) {
          throw new MiravoError(
            `Replacement staging for device "${entry.name}" failed and temporary device cleanup failed: ${formatThrownError(cleanupErr)}`,
            `Delete temporary device "${tempName}" in LE DeviceHub, then retry apply. Original register error: ${msg}`,
          );
        }
        throw preserveRetryableLECause(
          new MiravoError(
            `Replacement staging for device "${entry.name}" failed: ${msg}`,
            "Existing device was left unchanged. Check LE DeviceHub register constraints and retry apply.",
          ),
          err,
        );
      }

      try {
        await hub.deleteDevices([existing.ID], operationOptions);
      } catch (err) {
        const msg = formatThrownError(err);
        try {
          await hub.deleteDevices([tempDevice.ID], operationOptions);
        } catch (cleanupErr) {
          throw new MiravoError(
            `Device "${entry.name}" replacement could not delete the old device, and temporary cleanup failed: ${formatThrownError(cleanupErr)}`,
            `LE still contains "${entry.name}" and may contain temporary device "${tempName}". Delete "${tempName}" if present, then retry apply. Original delete error: ${msg}`,
          );
        }
        throw preserveRetryableLECause(
          new MiravoError(
            `Device "${entry.name}" replacement could not delete the old device: ${msg}`,
            "Existing device was left unchanged. Check LE DeviceHub permissions and retry apply.",
          ),
          err,
        );
      }

      let replaced: LEDevice;
      try {
        replaced = await hub.updateDevice(
          {
            ID: tempDevice.ID,
            Name: entry.name,
            Properties: dev.properties as LEItem[],
            MetaData: markers,
            Description: deviceDescription(dev),
          },
          operationOptions,
        );
      } catch (err) {
        const replaceMsg = formatThrownError(err);
        try {
          await hub.deleteDevices([tempDevice.ID], operationOptions).catch(() => {});
          const restored = await hub.createDevice(
            {
              DriverID: existing.DriverID,
              Name: existing.Name,
              Properties: toInputItems(existing.Properties),
              MetaData: toInputItems(existing.MetaData),
              Description: existing.Description,
            },
            operationOptions,
          );
          await hub.createRegisters(
            existingRegisters.map((reg) => ({
              DeviceID: restored.ID,
              Name: reg.Name,
              TagName: reg.TagName,
              ValueType: reg.ValueType,
              Properties: toInputItems(reg.Properties),
              MetaData: toInputItems(reg.MetaData),
              Description: reg.Description,
            })),
            operationOptions,
          );
          deviceByName.set(entry.name, restored);
        } catch (restoreErr) {
          throw new MiravoError(
            `Device "${entry.name}" replacement failed and rollback failed: ${formatThrownError(restoreErr)}`,
            `LE may be missing device "${entry.name}" or may contain temporary device "${tempName}". Recreate "${entry.name}" with its previous protocol and registers, delete "${tempName}" if present, then retry apply. Original replace error: ${replaceMsg}`,
          );
        }
        throw preserveRetryableLECause(
          new MiravoError(
            `Device "${entry.name}" replacement failed after deleting the original; old device was restored.`,
            `Check LE DeviceHub permissions and retry apply. Original replace error: ${replaceMsg}`,
          ),
          err,
        );
      }
      deviceByName.set(entry.name, replaced);
      await healOrWarn(replaced, dev, entry);
    } else if (existing) {
      // OPC UA: LE rejects createRegisters on a running driver with
      // "device already started"; healOrWarn restarts after the churn.
      if (dev.protocol === "opcua") {
        try {
          await hub.stopDevices([existing.ID], operationOptions);
        } catch (err) {
          if (isOperationAbort(err, opts.signal)) throw err;
          if (isRetryableLEError(err)) throw err;
          // benign: "already stopped" / "not running" / "not found"
        }
        await Bun.sleep(OPCUA_HEAL_GRACE_MS);
      }
      const existingRegisters = await hub.listRegisters(existing.ID, operationOptions);
      const existingRegisterInputs = buildRegisterInputsFromExisting(
        existing.ID,
        existingRegisters,
      );
      const result = await hub.updateDevice(
        {
          ID: existing.ID,
          Name: entry.name,
          Properties: dev.properties as LEItem[],
          MetaData: markers,
          Description: deviceDescription(dev),
        },
        operationOptions,
      );
      deviceByName.set(entry.name, result);
      try {
        await hub.deleteDeviceRegisters(existing.ID, operationOptions);
      } catch (err) {
        const msg = formatThrownError(err);
        throw preserveRetryableLECause(
          new MiravoError(
            `Device "${entry.name}" register refresh could not remove old registers: ${msg}`,
            "Existing registers were preserved. Check LE DeviceHub permissions and retry apply.",
          ),
          err,
        );
      }
      try {
        await hub.createRegisters(buildDesiredRegisterInputs(dev, existing.ID), operationOptions);
      } catch (err) {
        const msg = formatThrownError(err);
        try {
          await hub.deleteDeviceRegisters(existing.ID, operationOptions);
          await hub.createRegisters(existingRegisterInputs, operationOptions);
        } catch (rollbackErr) {
          throw new MiravoError(
            `Device "${entry.name}" register refresh created new registers but could not restore old registers: ${formatThrownError(rollbackErr)}`,
            `LE device "${entry.name}" may contain duplicate registers. Remove duplicate registers manually, then retry apply. Original create error: ${msg}`,
          );
        }
        throw preserveRetryableLECause(
          new MiravoError(
            `Device "${entry.name}" register refresh could not create new registers: ${msg}`,
            "Old registers could not be recreated after the failed refresh. Check LE DeviceHub permissions and retry apply.",
          ),
          err,
        );
      }
      await healOrWarn(result, dev, entry);
    } else {
      const driverId = driverIdByProtocol.get(dev.protocol);
      if (!driverId) throw new Error(`Driver for protocol "${dev.protocol}" not resolved`);

      let createdDeviceId: string | undefined;
      let result: LEDevice;
      try {
        result = await hub.createDevice(
          {
            DriverID: driverId,
            Name: entry.name,
            Properties: dev.properties as LEItem[],
            MetaData: markers,
            Description: deviceDescription(dev),
          },
          operationOptions,
        );
        createdDeviceId = result.ID;
      } catch (err) {
        if (dev.protocol === "opcua") {
          try {
            await cleanupCreatedDeviceIfPresent(dev, createdDeviceId);
          } catch (cleanupErr) {
            throw new MiravoError(
              `Device "${entry.name}" create failed and cleanup of the stopped OPC UA device also failed: ${formatThrownError(cleanupErr)}`,
              "",
            );
          }
        }
        throw err;
      }
      try {
        await hub.createRegisters(buildDesiredRegisterInputs(dev, result.ID), operationOptions);
      } catch (err) {
        const msg = formatThrownError(err);
        try {
          await cleanupCreatedDeviceIfPresent(dev, result.ID);
        } catch (cleanupErr) {
          throw new MiravoError(
            `Device "${entry.name}" create failed and cleanup of the new device also failed: ${formatThrownError(cleanupErr)}`,
            `Delete stopped device "${entry.name}" in LE DeviceHub, then retry apply. Original create error: ${msg}`,
          );
        }
        throw preserveRetryableLECause(
          new MiravoError(
            `Device "${entry.name}" create did not complete cleanly: ${msg}`,
            "Miravo removed the newly created device to avoid leaving a stopped/orphaned resource in DeviceHub. Check the underlying DeviceHub error and retry apply.",
          ),
          err,
        );
      }
      deviceByName.set(entry.name, result);
      await healOrWarn(result, dev, entry);
    }
    log(
      `✓ ${entry.action.toUpperCase()} device ${entry.name} [${dev.protocol}] (${dev.tags.length} tags)`,
    );
    applied++;
    emitProgress("device", entry.name, entry.action, "success", undefined, dev.tags.length);
  }

  async function execModelImport(entry: PlanEntry): Promise<void> {
    const model = desiredModelByName.get(entry.name);
    if (!model) throw new Error(`Desired model "${entry.name}" not found`);

    // LE ImportModel always creates a new model entity — it does not upsert.
    // Existing models are no-op; schema changes require cleanup and re-apply.
    if (entry.action === "noop") {
      log(`✓ NOOP DT model ${entry.name} (exists; cleanup and re-apply to change schema)`);
      emitProgress("model", entry.name, entry.action, "success");
      return;
    }

    await dt.importModel(
      resolveModelMarkersInImport(model.leDtJson, {
        miravoId: opts.miravoId,
        templateId: opts.templateId,
      }),
      operationOptions,
    );
    log(`✓ CREATE DT model ${entry.name}`);
    applied++;
    emitProgress("model", entry.name, entry.action, "success");
  }

  async function execAsset(entry: PlanEntry): Promise<void> {
    const inst = desiredAssetByName.get(entry.name);
    if (!inst) throw new Error(`Desired asset "${entry.name}" not found`);

    if (entry.action === "noop") {
      reportNoop(entry, "DT instance");
      return;
    }

    const dtModelName = inst.dtModelName;
    const leModel = getSingleModelByName(dtModelName);
    if (!leModel) {
      throw new Error(`DT model "${dtModelName}" not found on LE. Ensure models are in scope.`);
    }

    const dtTopic = instanceTopic(leModel.Name, entry.name);
    const existing = instanceByName.get(entry.name);
    if (existing) {
      const result = await dt.updateInstance(
        {
          ID: existing.ID,
          ModelID: leModel.ID,
          Name: entry.name,
          Topic: dtTopic,
          Interval: DT_INSTANCE_INTERVAL,
        },
        operationOptions,
      );
      instanceByName.set(entry.name, result);
      await dt.setInstanceState(result.ID, true, operationOptions);
    } else {
      const result = await dt.createInstance(
        {
          ModelID: leModel.ID,
          Name: entry.name,
          Topic: dtTopic,
          Interval: DT_INSTANCE_INTERVAL,
        },
        operationOptions,
      );
      instanceByName.set(entry.name, result);
      await dt.setInstanceState(result.ID, true, operationOptions);
    }

    const leInst = instanceByName.get(entry.name);
    if (leInst) {
      try {
        const existingAttrs = await dt.listStaticAttributes(
          { instanceId: leInst.ID },
          operationOptions,
        );
        const attrByKey = new Map(existingAttrs.map((attr) => [attr.Key, attr]));
        const instanceMarkers = buildInstanceMarkers(inst, opts, desired.template);
        const updates = instanceMarkers
          .map((marker) => {
            const attr = attrByKey.get(marker.Key);
            if (!attr) return undefined;
            return {
              ID: attr.ID,
              ModelID: attr.ModelID,
              InstanceID: attr.InstanceID,
              Key: marker.Key,
              Value: marker.Value,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== undefined);

        const missing = instanceMarkers
          .map((marker) => marker.Key)
          .filter((key) => !attrByKey.has(key));
        if (missing.length > 0) {
          recordNonFatalFailure(
            `asset ${entry.name}: missing placeholder attrs on model (${missing.join(", ")})`,
          );
        }
        if (updates.length > 0) {
          await dt.updateInstanceStaticAttributes(leInst.ID, updates, operationOptions);
        }
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        const msg = formatThrownError(err);
        recordNonFatalFailure(`could not set markers on asset ${entry.name}: ${msg}`);
      }
    }

    log(`✓ ${entry.action.toUpperCase()} DT instance ${entry.name}`);
    applied++;
    emitProgress("asset", entry.name, entry.action, "success");
  }

  async function execParamSync(entry: PlanEntry): Promise<void> {
    const inst = desiredAssetByName.get(entry.name);
    if (!inst) throw new Error(`Desired asset "${entry.name}" not found for param sync`);

    if (entry.action === "noop") {
      reportNoop(entry, `DT parameter device=${inst.boundDeviceName} on`);
      return;
    }

    const leInst = instanceByName.get(entry.name);
    if (!leInst) throw new Error(`LE asset "${entry.name}" not found for param sync`);

    const deviceAlias = inst.boundDeviceName;
    await dt.setInstanceParameters(
      leInst.ID,
      [{ Name: "device", Value: deviceAlias }],
      operationOptions,
    );
    log(`✓ SYNC DT parameter device=${deviceAlias} on ${entry.name}`);
    applied++;
    emitProgress("param-sync", entry.name, entry.action, "success");
  }

  const execByPhase: Record<PhaseKey, (entry: PlanEntry) => Promise<void>> = {
    device: execDevice,
    model: execModelImport,
    asset: execAsset,
    "param-sync": execParamSync,
  };

  async function runEntryWithRetry(
    entry: PlanEntry,
    phase: PhaseKey,
    fn: (entry: PlanEntry) => Promise<void>,
  ): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        await fn(entry);
        return;
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        const delay = LE_ENTRY_RETRY_DELAYS_MS[attempt];
        if (delay === undefined || !isRetryableLEError(err)) throw err;
        log(
          `↻ ${entry.action.toUpperCase()} ${phase} ${entry.name} — transient (attempt ${attempt + 1}/${LE_ENTRY_RETRY_DELAYS_MS.length + 1}): ${formatThrownError(err)}`,
        );
        await Bun.sleep(delay);
      }
    }
  }

  async function runPhase(
    phase: PhaseKey,
    entries: readonly PlanEntry[],
    fn: (entry: PlanEntry) => Promise<void>,
  ): Promise<{ entry: PlanEntry; error: string }[]> {
    const phaseFailures: { entry: PlanEntry; error: string }[] = [];

    await pMap(
      entries,
      async (entry) => {
        try {
          await runEntryWithRetry(entry, phase, fn);
        } catch (err) {
          if (isOperationAbort(err, opts.signal)) throw err;
          const msg = formatThrownError(err);
          log(`✗ ${entry.action.toUpperCase()} ${phase} ${entry.name} — ${msg}`);
          emitProgress(phase, entry.name, entry.action, "failed", msg);
          phaseFailures.push({ entry, error: msg });
        }
      },
      { concurrency: LE_PHASE_CONCURRENCY, ...(opts.signal ? { signal: opts.signal } : {}) },
    );

    return phaseFailures;
  }

  const allFailedEntries: { entry: PlanEntry; error: string }[] = [];

  const refreshModelCache = async () => {
    const models = await dt.listModels(operationOptions);
    modelsByName.clear();
    for (const [name, list] of indexModelsByName(models)) {
      modelsByName.set(name, list);
    }
  };

  function failAllEntries(phase: string, entries: readonly PlanEntry[], msg: string): void {
    log(`✗ ${phase} pre-phase setup failed — ${msg}`);
    for (const entry of entries) {
      emitProgress(phase, entry.name, entry.action, "failed", msg);
      allFailedEntries.push({ entry, error: msg });
    }
  }

  // --- Parallel: device + model (target independent LE services) ---

  async function executeDevicePhase(): Promise<void> {
    const entries = groups.get("device");
    if (!entries?.length) return;

    try {
      const neededProtocols = new Set(
        entries
          .filter((e) => e.action === "create" || e.action === "replace")
          .map((e) => desiredDeviceByName.get(e.name)?.protocol)
          .filter((p): p is ProtocolName => p !== undefined),
      );
      for (const proto of neededProtocols) {
        if (!driverIdByProtocol.has(proto)) {
          const driver = await hub.resolveDriverByName(getDriverName(proto), operationOptions);
          driverIdByProtocol.set(proto, driver.ID);
        }
      }
    } catch (err) {
      if (isOperationAbort(err, opts.signal)) throw err;
      failAllEntries("device", entries, formatThrownError(err));
      return;
    }

    allFailedEntries.push(...(await runPhase("device", entries, execDevice)));
  }

  async function executeModelPhase(): Promise<void> {
    const entries = groups.get("model");
    if (!entries?.length) return;

    allFailedEntries.push(...(await runPhase("model", entries, execModelImport)));

    if (entries.some((e) => e.action === "create")) {
      try {
        await refreshModelCache();
      } catch (err) {
        if (isOperationAbort(err, opts.signal)) throw err;
        try {
          await refreshModelCache();
        } catch (retryErr) {
          if (isOperationAbort(retryErr, opts.signal)) throw retryErr;
          log("⚠ Warning: model cache refresh failed — markers may be incomplete");
        }
      }
    }
  }

  await Promise.all([executeDevicePhase(), executeModelPhase()]);

  let skipAssetPhases = false;

  if (groups.has("asset") && !groups.has("model")) {
    try {
      await refreshModelCache();
    } catch (err) {
      if (isOperationAbort(err, opts.signal)) throw err;
      const msg = formatThrownError(err);
      // biome-ignore lint/style/noNonNullAssertion: group guaranteed to exist by scope dependency check
      failAllEntries("asset", groups.get("asset")!, msg);
      const ps = groups.get("param-sync");
      if (ps?.length) failAllEntries("param-sync", ps, msg);
      skipAssetPhases = true;
    }
  }

  if (!skipAssetPhases) {
    for (const phase of ["asset", "param-sync"] as const) {
      const entries = groups.get(phase);
      if (!entries?.length) continue;
      allFailedEntries.push(...(await runPhase(phase, entries, execByPhase[phase])));
    }
  }

  const totalFailed = allFailedEntries.length + nonFatalFailures;
  return {
    plan,
    applied,
    failed: totalFailed,
    failedEntries: allFailedEntries,
    error: allFailedEntries[0]?.error,
  };
}
