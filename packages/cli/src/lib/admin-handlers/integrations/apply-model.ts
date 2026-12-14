import { type ContentCatalog, deriveAssetPrefix } from "@miravo/core";
import { dataTypeToModbus } from "@miravo/modbus";
import type {
  AssetModel,
  IntegrationExposedPorts,
  Manifest,
  ManifestTag,
  ModelSchema,
  ProtocolName,
} from "@miravo/shared";
import { AssetModelSchema, MiravoError } from "@miravo/shared";
import { parse as parseYAML } from "yaml";
import { buildLeDtJsonFromSchema } from "../../../commands/start/catalog-le-dt.ts";
import { resolveCatalogModel } from "../../catalog-models.ts";
import type {
  ApplyDesiredState,
  DesiredAsset,
  DesiredDevice,
  DesiredModel,
  DesiredTag,
} from "../../le/le-apply.ts";
import { buildLeDeviceHubDeviceProperties } from "../../le/le-devicehub-properties.ts";
import { resolveProtocolPort, resolveSourceHost } from "../../le/le-endpoint.ts";
import { toLeAliasName } from "../../le/le-names.ts";
import { buildS7Tags } from "../../le/le-s7-tags.ts";
import { toModelSchema } from "../../le/le-static-model-schema.ts";
import type { ProtocolPortDecision } from "../../le/le-static-planner.ts";
import { MODBUS_VALUE_TYPE, OPCUA_VALUE_TYPE } from "../../le/le-value-types.ts";

interface BuildModelDesiredInput {
  readonly modelName: string;
  readonly catalog: ContentCatalog;
  readonly sourceHostname: string;
  readonly protocol: ProtocolName;
  readonly deviceName?: string | undefined;
  readonly livePorts?: Partial<Record<ProtocolName, number>> | undefined;
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
  readonly liveManifest?: Manifest | undefined;
}

interface BuildModelDesiredResult {
  readonly desired: ApplyDesiredState;
  readonly portDecisions: readonly ProtocolPortDecision[];
}

function resolveModelAssetId(modelName: string, raw: string | undefined): string {
  const defaultId = `${deriveAssetPrefix(modelName)}-001`;
  if (raw === undefined || raw.trim() === "") return defaultId;

  const value = raw.trim().toLowerCase();
  if (value.length > 120)
    throw new MiravoError(
      `Device name is too long (${value.length} characters).`,
      "Use at most 120 characters, e.g. motor-001 or my-line-a-motor.",
    );
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw new MiravoError(
      `Invalid device name "${raw.trim()}".`,
      "Use lowercase letters, numbers, and hyphens only (e.g. motor-001 or pump-line-1).",
    );
  }
  return value;
}

function buildTagsForModel(
  assetId: string,
  model: AssetModel,
  protocol: ProtocolName,
): readonly DesiredTag[] {
  const members = Object.entries(model.members);
  if (protocol === "opcua") {
    return members.map(([memberName, memberDef]) => ({
      name: `ns=1;s=${assetId}/${memberName}`,
      tagName: memberName,
      valueType: OPCUA_VALUE_TYPE[memberDef.data_type] ?? "string",
      properties: [],
      unsPath: `${assetId}/${memberName}`,
      access: memberDef.access,
      unit: memberDef.unit,
      euRange: "eu_range" in memberDef ? memberDef.eu_range : undefined,
    }));
  }
  if (protocol === "mqtt") {
    return members.map(([memberName, memberDef]) => ({
      name: `${assetId}/${memberName}`,
      tagName: memberName,
      valueType: "string",
      properties: [],
      unsPath: `${assetId}/${memberName}`,
      access: memberDef.access,
      unit: memberDef.unit,
      euRange: "eu_range" in memberDef ? memberDef.eu_range : undefined,
    }));
  }
  if (protocol === "modbus") {
    const tags: DesiredTag[] = [];
    let nextAddress = 0;

    for (const [memberName, memberDef] of [...members].sort(([a], [b]) => a.localeCompare(b))) {
      const typeInfo = dataTypeToModbus(memberDef.data_type);
      if (!typeInfo) continue;

      tags.push({
        name: "H",
        tagName: memberName,
        valueType: MODBUS_VALUE_TYPE[typeInfo.encoding] ?? "float32",
        properties: [
          { Key: "address", Value: String(nextAddress) },
          { Key: "count", Value: "1" },
          { Key: "pollingInterval", Value: "1000" },
          { Key: "endianness", Value: "AB CD" },
        ],
        unsPath: `${assetId}/${memberName}`,
        access: memberDef.access,
        unit: memberDef.unit,
        euRange: "eu_range" in memberDef ? memberDef.eu_range : undefined,
      });
      nextAddress += typeInfo.registerCount;
    }

    return tags;
  }
  if (protocol === "s7")
    throw new MiravoError(
      `Asset "${assetId}" is not running, and S7 DB numbers are assigned when it starts.`,
      `Spawn a ${model.model.name} asset with S7 enabled, then apply it with s7.`,
    );
  if (protocol === "sparkplug")
    throw new Error(
      "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
    );
  const _never: never = protocol;
  throw new Error(`Unknown protocol: ${_never}`);
}

function modbusValueTypeFromDataType(dataType: string): string {
  switch (dataType) {
    case "Double":
    case "Float":
      return "float32";
    case "Int32":
      return "int32";
    case "UInt32":
      return "uint32";
    case "Boolean":
    case "UInt16":
      return "word";
    default:
      return "float32";
  }
}

function stringProperty(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function resolveLiveAsset(
  manifest: Manifest | undefined,
  assetId: string,
  modelName: string,
  protocol: ProtocolName,
): { readonly browsePath: string; readonly tags: readonly ManifestTag[] } | undefined {
  if (!manifest) return undefined;

  const assetTags = manifest.tags.filter((tag) => tag.asset === assetId);
  if (assetTags.length === 0) return undefined;

  const modelTags = assetTags.filter((tag) => tag.model === modelName);
  if (modelTags.length === 0) {
    const actualModels = [...new Set(assetTags.map((tag) => tag.model))].join(", ");
    throw new MiravoError(
      `Running asset "${assetId}" uses model "${actualModels}", not "${modelName}".`,
      `Choose a ${modelName} asset exposed through ${protocol}, or spawn a new ${modelName} asset for ${protocol} and apply it with ${protocol}.`,
    );
  }

  const protocolTags = modelTags.filter((tag) => tag.protocols[protocol] !== undefined);
  if (protocolTags.length === 0) {
    const exposedProtocols = [
      ...new Set(modelTags.flatMap((tag) => Object.keys(tag.protocols))),
    ].sort();
    const exposed = exposedProtocols.length > 0 ? exposedProtocols.join(", ") : "no protocol";
    throw new MiravoError(
      `Running asset "${assetId}" is exposed through ${exposed}, not ${protocol}.`,
      `Use ${exposed}, or spawn a new ${modelName} asset for ${protocol} and apply it with ${protocol}.`,
    );
  }

  return {
    browsePath: modelTags[0]?.browsePath ?? assetId,
    tags: protocolTags,
  };
}

function buildTagsFromManifest(
  tags: readonly ManifestTag[],
  protocol: ProtocolName,
): readonly DesiredTag[] {
  switch (protocol) {
    case "opcua":
      return tags.map((tag) => ({
        name:
          stringProperty(tag.protocols["opcua"]?.["nodeId"]) ??
          `ns=1;s=${tag.browsePath}/${tag.member}`,
        tagName: tag.member,
        valueType: OPCUA_VALUE_TYPE[tag.dataType] ?? "string",
        properties: [],
        unsPath: `${tag.browsePath}/${tag.member}`,
        access: tag.access,
        unit: tag.unit,
        euRange: tag.euRange,
      }));

    case "mqtt":
      return tags.map((tag) => ({
        name: stringProperty(tag.protocols["mqtt"]?.["topic"]) ?? `${tag.browsePath}/${tag.member}`,
        tagName: tag.member,
        valueType: "string",
        properties: [],
        unsPath: `${tag.browsePath}/${tag.member}`,
        access: tag.access,
        unit: tag.unit,
        euRange: tag.euRange,
      }));

    case "modbus":
      return tags.map((tag) => {
        const modbus = tag.protocols["modbus"] ?? {};
        const address = stringProperty(modbus["address"]);
        if (address === undefined) {
          throw new MiravoError(
            `Missing runtime Modbus address for "${tag.asset}/${tag.member}".`,
            "Inspect the running manifest and re-apply after the Modbus adapter has started.",
          );
        }
        const registerType = stringProperty(modbus["registerType"]);

        return {
          name: "H",
          tagName: tag.member,
          valueType:
            (registerType ? MODBUS_VALUE_TYPE[registerType] : undefined) ??
            modbusValueTypeFromDataType(tag.dataType),
          properties: [
            { Key: "address", Value: address },
            { Key: "count", Value: "1" },
            { Key: "pollingInterval", Value: "1000" },
            { Key: "endianness", Value: "AB CD" },
          ],
          unsPath: `${tag.browsePath}/${tag.member}`,
          access: tag.access,
          unit: tag.unit,
          euRange: tag.euRange,
        };
      });

    case "s7": {
      const missing = tags.find(
        (tag) =>
          !Number.isInteger(tag.protocols["s7"]?.["dbNumber"]) ||
          !Number.isInteger(tag.protocols["s7"]?.["byteOffset"]),
      );
      if (missing)
        throw new MiravoError(
          `Missing runtime S7 address for "${missing.asset}/${missing.member}".`,
          "Inspect the running manifest and re-apply after the S7 adapter has started.",
        );
      const assetId = tags[0]?.asset ?? "";
      return buildS7Tags({
        assetId,
        browsePath: tags[0]?.browsePath ?? assetId,
        members: tags.map((tag) => ({
          memberName: tag.member,
          dataType: tag.dataType,
          access: tag.access,
          unit: tag.unit,
          euRange: tag.euRange,
        })),
        liveTagsByMember: new Map(tags.map((tag) => [tag.member, tag])),
      });
    }

    case "sparkplug":
      throw new Error(
        "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
      );
    default: {
      const _never: never = protocol;
      throw new Error(`Unknown protocol: ${_never}`);
    }
  }
}

async function buildDesiredStateFromModel(
  input: BuildModelDesiredInput,
): Promise<BuildModelDesiredResult> {
  if (!input.sourceHostname.trim())
    throw new MiravoError(
      "sourceHostname must not be empty.",
      "Provide a valid hostname or IP address for the source server.",
    );

  const modelPath = (await resolveCatalogModel(input.catalog, input.modelName)).path;
  let model: AssetModel;
  try {
    model = AssetModelSchema.parse(parseYAML(await Bun.file(modelPath).text()));
  } catch (error) {
    throw new MiravoError(
      `Failed to parse model "${input.modelName}".`,
      error instanceof Error ? error.message : "Ensure the model YAML is valid.",
    );
  }

  const assetId = resolveModelAssetId(input.modelName, input.deviceName);
  const leName = toLeAliasName(assetId);
  const liveAsset = resolveLiveAsset(input.liveManifest, assetId, model.model.name, input.protocol);
  const resolved = resolveProtocolPort(input.protocol, { live: input.livePorts });
  const endpointPort = input.exposedPorts?.[input.protocol] ?? resolved.port;
  const dtModelName = input.modelName.toUpperCase();
  const modelSchema: ModelSchema = toModelSchema(model);
  const browsePath = liveAsset?.browsePath ?? assetId;
  const tags = liveAsset
    ? buildTagsFromManifest(liveAsset.tags, input.protocol)
    : buildTagsForModel(assetId, model, input.protocol);
  const host = resolveSourceHost(input.sourceHostname, assetId, input.protocol);
  const devices: DesiredDevice[] = [
    {
      assetId: assetId,
      modelName: input.modelName,
      protocol: input.protocol,
      deviceName: leName,
      browsePath,
      endpoint: { host, port: endpointPort },
      properties: buildLeDeviceHubDeviceProperties(input.protocol, host, endpointPort),
      tags,
    },
  ];
  const models: DesiredModel[] = [
    {
      name: dtModelName,
      leDtJson: JSON.parse(
        buildLeDtJsonFromSchema(modelSchema, undefined, new Set(tags.map((tag) => tag.tagName))),
      ) as unknown,
    },
  ];
  const assets: DesiredAsset[] = [
    {
      assetId: assetId,
      modelName: input.modelName,
      dtInstanceName: leName,
      dtModelName,
      boundDeviceName: leName,
      browsePath,
      areaName: "",
      lineName: "",
    },
  ];
  return {
    desired: { devices, models, assets: assets },
    portDecisions: [{ protocol: input.protocol, port: resolved.port, source: resolved.source }],
  };
}

export { buildDesiredStateFromModel };
