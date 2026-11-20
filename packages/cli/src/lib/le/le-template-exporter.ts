/**
 * Litmus Edge template export (JSON + tags CSV) from desired state.
 *
 * The JSON template includes hardcoded `driverId` per protocol to support direct upload to LE.
 * The CSV template uses `driverName` since that is expected by the LE CSV import format.
 */

import {
  MiravoError,
  type MiravoTemplate,
  type ProtocolName,
  resolveNamespaceValues,
} from "@miravo/shared";
import type { ApplyDesiredState, DesiredDevice, DesiredTag } from "./le-apply.ts";
import { buildLeDeviceHubDeviceProperties } from "./le-devicehub-properties.ts";
import { LE_DRIVER_IDS } from "./le-drivers.ts";
import {
  encodeDeviceMarkers,
  encodeMarkerOwner,
  MIRAVO_MARKER_KEY,
  UNS_PATH_KEY,
} from "./le-markers.ts";
import { buildTagsCSV } from "./le-tags-csv.ts";

const ZERO = "00000000-0000-0000-0000-000000000000";

interface LeExportResult {
  readonly templateJson: string;
  readonly tagsCSV: string;
}

/**
 * Convert offline desired state into a full LE template JSON + tags CSV.
 *
 * The JSON includes devicehub devices with registers, DT models and instances,
 * and stats config. The CSV covers all tags across all devices in one file,
 * with deviceId/registerId cross-referenced from the generated template.
 */
export function buildLeExport(
  desired: ApplyDesiredState,
  templateId: string,
  miravoId: string,
): LeExportResult {
  const generatedDevices = desired.devices.map((d) => generateDevice(d, templateId, miravoId));
  const topicExpressions = new Map<string, string>();
  const modelObjects = extractModelObjects(desired, templateId, miravoId, topicExpressions);
  const modelByName = new Map(
    modelObjects.map((m) => [(m as Record<string, unknown>)["name"] as string, m]),
  );
  const instanceObjects = desired.assets.map((inst) => {
    const model = modelByName.get(inst.dtModelName);
    if (!model) {
      throw new MiravoError(
        `Model "${inst.dtModelName}" not found in desired state`,
        "Ensure the desired state includes this DT model before exporting the LE template.",
      );
    }
    return buildInstance(
      crypto.randomUUID(), // LE requires a UUID, not the human-readable assetId
      inst.dtInstanceName,
      inst.assetId,
      inst.boundDeviceName,
      templateId,
      miravoId,
      model as Record<string, unknown>,
      inst.browsePath,
      { areaName: inst.areaName, lineName: inst.lineName, assetId: inst.assetId },
      desired.template,
      topicExpressions,
    );
  });

  const template = {
    devicehub: { Devs: generatedDevices.map((g) => g.devObj) },
    dtwin: { models: modelObjects, instances: instanceObjects },
    stats: buildStats(generatedDevices),
  };

  return {
    templateJson: JSON.stringify(template, null, 2),
    tagsCSV: buildTagsCSV(generatedDevices),
  };
}

interface GeneratedDevice {
  readonly id: string;
  readonly name: string;
  readonly assetId: string;
  readonly modelName: string;
  readonly protocol: ProtocolName;
  readonly registers: GeneratedRegister[];
  readonly devObj: unknown;
}

interface GeneratedRegister {
  readonly id: string;
  readonly tag: DesiredTag;
  readonly protocol: ProtocolName;
}

function generateDevice(
  device: DesiredDevice,
  templateId: string,
  miravoId: string,
): GeneratedDevice {
  const deviceId = crypto.randomUUID();
  const registers: GeneratedRegister[] = device.tags.map((tag) => ({
    id: crypto.randomUUID(),
    tag,
    protocol: device.protocol,
  }));

  const markers = encodeDeviceMarkers({
    miravoId,
    templateId,
    assetId: device.assetId,
    unsPath: device.browsePath,
  });

  if (device.protocol === "sparkplug")
    throw new Error(
      "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
    );
  const devObj = {
    Dev: {
      id: deviceId,
      name: device.deviceName,
      driverId: LE_DRIVER_IDS[device.protocol],
      settings: buildDeviceSettings(device),
      aliasTopics: true,
      meta_tags: Object.fromEntries(markers.map(({ Key, Value }) => [Key, Value])),
      debug: false,
      stopped: true,
      version: "0.0.1",
    },
    Registers: registers.map((r) => buildRegisterObj(r, deviceId)),
  };

  return {
    id: deviceId,
    name: device.deviceName,
    assetId: device.assetId,
    modelName: device.modelName,
    protocol: device.protocol,
    registers,
    devObj,
  };
}

function buildDeviceSettings(device: DesiredDevice): Record<string, string> {
  const { host, port } = device.endpoint;
  return Object.fromEntries(
    buildLeDeviceHubDeviceProperties(device.protocol, host, port).map((item) => [
      item.Key,
      item.Value,
    ]),
  );
}

function buildRegisterObj(reg: GeneratedRegister, deviceId: string): Record<string, unknown> {
  return {
    id: reg.id,
    deviceId,
    value_type: reg.tag.valueType,
    name: reg.tag.name,
    tag_name: reg.tag.tagName,
    settings: buildRegisterSettings(reg.tag, reg.protocol),
  };
}

function buildRegisterSettings(tag: DesiredTag, protocol: ProtocolName): Record<string, string> {
  if (protocol === "modbus") {
    const propMap = new Map(tag.properties.map((p) => [p.Key, p.Value]));
    return {
      address: propMap.get("address") ?? "0",
      count: "1",
      pollingInterval: "1000",
    };
  }
  if (protocol === "s7") return Object.fromEntries(tag.properties.map((p) => [p.Key, p.Value]));
  return {};
}

/**
 * Adapt leDtJson models for /dm/template/v2 import. The ImportModel mutation
 * and the template import use different subsets of the model schema:
 *
 * - version: must be absent (0 causes "restore failed")
 * - dynamicAttributes.topicExpression: must be absent (template rejects it; assets carry it)
 * - parameters: must include id/ownerId/ownerType (template rejects simple {name,value} form)
 * - staticAttributes: $param.* references and __miravo_placeholder__ are resolved/sanitized
 */
function extractModelObjects(
  desired: ApplyDesiredState,
  templateId: string,
  miravoId: string,
  topicExpressions: Map<string, string>,
): unknown[] {
  return desired.models.flatMap((m) => {
    const arr = m.leDtJson as unknown[];
    const models = Array.isArray(arr) ? arr : [arr];
    return models.map((model) => {
      if (!model || typeof model !== "object") return model;
      const { version: _v, ...rest } = model as Record<string, unknown>;
      const modelId = rest["id"] as string;

      const dynAttrs = rest["dynamicAttributes"] as Array<Record<string, unknown>> | undefined;
      if (dynAttrs) {
        for (const attr of dynAttrs) {
          const name = String(attr["name"] ?? "");
          const topicExpression = attr["topicExpression"];
          if (name && typeof topicExpression === "string") {
            topicExpressions.set(`${modelId}\0${name}`, topicExpression);
          }
        }
        rest["dynamicAttributes"] = dynAttrs.map(
          ({ topicExpression: _te, topic: _t, ...attr }) => ({
            ...attr,
            topic: "",
            unit: sanitizeUnit(String(attr["unit"] ?? "")),
          }),
        );
      }

      const params = rest["parameters"] as Array<Record<string, unknown>> | undefined;
      if (params?.[0] && !params[0]["id"]) {
        rest["parameters"] = params.map((p) => ({
          id: crypto.randomUUID(),
          ownerId: modelId,
          ownerType: 2,
          name: p["name"],
          value: p["value"],
        }));
      }

      const staticAttrs = rest["staticAttributes"] as Array<Record<string, unknown>> | undefined;
      if (staticAttrs) {
        rest["staticAttributes"] = staticAttrs.map((a) => {
          const key = String(a["key"] ?? "");
          let value = String(a["value"] ?? "");
          if (key === MIRAVO_MARKER_KEY) value = encodeMarkerOwner({ miravoId, templateId });
          // LE rejects $param.* template references and empty values
          if (value.startsWith("$")) value = "N/A";
          return { ...a, value };
        });
      }

      return rest;
    });
  });
}

function buildInstance(
  assetId: string,
  instanceName: string,
  miravoAssetId: string,
  deviceName: string,
  templateId: string,
  miravoId: string,
  model: Record<string, unknown>,
  browsePath: string,
  envScope: { readonly areaName: string; readonly lineName: string; readonly assetId: string },
  template: MiravoTemplate | undefined,
  topicExpressions: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const modelId = model["id"] as string;
  const modelNameLower = (model["name"] as string).toLowerCase();

  const modelDynAttrs = (model["dynamicAttributes"] as Array<Record<string, unknown>>) ?? [];
  const modelStaticAttrs = (model["staticAttributes"] as Array<Record<string, unknown>>) ?? [];
  const modelParams = (model["parameters"] as Array<Record<string, unknown>>) ?? [];
  const envValues = template?.namespace ? resolveNamespaceValues(template, envScope) : [];
  const envByKey = new Map(envValues.map((value) => [value.key, value.value]));

  const dynamicAttributes = modelDynAttrs.map((a) => {
    const name = String(a["name"] ?? "");
    // The LE template import format rejects `topicExpression` on model objects,
    // but asset objects require it.
    const topicExpression =
      topicExpressions.get(`${modelId}\0${name}`) ?? `devicehub.alias.{device}.${name}`;
    return {
      id: crypto.randomUUID(),
      modelId: ZERO,
      parentId: a["id"] as string,
      instanceId: assetId,
      topic: "",
      name,
      unit: sanitizeUnit(String(a["unit"] ?? "")),
      dataType: a["dataType"] ?? "",
      schemaId: a["schemaId"] ?? ZERO,
      skipParentKey: a["skipParentKey"] ?? false,
      topicExpression,
    };
  });

  const staticAttributes = modelStaticAttrs.map((a) => {
    const key = String(a["key"] ?? "");
    let value: string;
    const envValue = envByKey.get(key);
    if (envValue !== undefined) {
      value = sanitizeStaticValue(envValue);
    } else {
      switch (key) {
        case MIRAVO_MARKER_KEY:
          value = encodeMarkerOwner({ miravoId, templateId, assetId: miravoAssetId });
          break;
        case UNS_PATH_KEY:
          value = browsePath;
          break;
        default:
          value = sanitizeStaticValue(String(a["value"] ?? ""));
      }
    }
    return {
      id: crypto.randomUUID(),
      parentId: a["id"] as string,
      modelId: ZERO,
      instanceId: assetId,
      key,
      value,
      type: a["type"] ?? 0,
    };
  });

  const parameters = modelParams.map((p) => ({
    id: crypto.randomUUID(),
    ownerId: assetId,
    ownerType: 1,
    name: p["name"] as string,
    value: p["name"] === "device" ? deviceName : (p["value"] as string),
  }));

  return {
    id: assetId,
    modelId,
    name: instanceName,
    topic: `digitaltwins.${modelNameLower}.${instanceName}`,
    interval: 1,
    image: "",
    dynamicAttributes,
    staticAttributes,
    transformationBackup: null,
    parameters,
    flatten: false,
    isEnabled: true,
    publishAttributes: false,
  };
}

function buildStats(devices: GeneratedDevice[]): Record<string, unknown> {
  const statsDevices = devices.map((d) => ({
    name: d.name,
    id: d.id,
    retention_hours: 720,
    save_all: true,
    topic: `devicehub.alias.${d.name}.>`,
  }));

  const timeseries = devices.map((d) => ({
    id: d.id,
    name: d.name,
    topics: [`devicehub.alias.${d.name}.>`],
  }));

  return {
    devices: statsDevices,
    timeseries,
    timeseries_db: { source: "internal", enabled: true },
  };
}

/** LE rejects staticAttribute values that are empty or have leading/trailing spaces. */
function sanitizeStaticValue(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "N/A";
}

/** LE rejects dynamicAttribute units containing /, ^, or %. */
function sanitizeUnit(unit: string): string {
  return unit.replace(/[/^%]/g, "");
}
