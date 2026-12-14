import { dirname } from "node:path";
import type { ContentCatalog } from "@miravo/core";
import { parseAssetModelText, parseTemplateText } from "@miravo/core";
import type { RegisterAsset } from "@miravo/modbus";
import { allocateRegisterBlocks, dataTypeToModbus } from "@miravo/modbus";
import type { S7LayoutAsset, S7LayoutMember } from "@miravo/s7";
import { planS7Layout } from "@miravo/s7";
import type {
  AssetModel,
  Manifest,
  ManifestTag,
  MiravoTemplate,
  ProtocolName,
} from "@miravo/shared";
import {
  buildGeneratedAssetName,
  buildTemplateAssetPrefix,
  MiravoError,
  normalizeAssetPrefix,
  resolveProtocolScope,
  resolveTemplateLimits,
  scopeTemplateAssetIds,
  writtenAssetIds,
} from "@miravo/shared";
import { buildLeDtJsonFromSchema } from "../../commands/start/catalog-le-dt.ts";
import {
  buildUNSBasePath,
  collectReferencedModels,
  templateIdForEntry,
} from "../template-utils.ts";
import type {
  ApplyDesiredState,
  DesiredAsset,
  DesiredDevice,
  DesiredModel,
  DesiredTag,
} from "./le-apply.ts";
import { buildLeDeviceHubDeviceProperties } from "./le-devicehub-properties.ts";
import { LE_PROTOCOL_ORDER } from "./le-drivers.ts";
import type { ProtocolPortSource } from "./le-endpoint.ts";
import { resolveProtocolPort, resolveSourceHost } from "./le-endpoint.ts";
import { toLeAliasName } from "./le-names.ts";
import { buildS7Tags } from "./le-s7-tags.ts";
import { toModelSchema } from "./le-static-model-schema.ts";
import { MODBUS_VALUE_TYPE, OPCUA_VALUE_TYPE } from "./le-value-types.ts";
import { assetModel, injectedMembers, twinModel } from "./production-model.ts";

interface StaticPlannerFilters {
  readonly area?: string | undefined;
  readonly line?: string | undefined;
  readonly asset?: string | undefined;
  readonly assetIds?: ReadonlySet<string> | undefined;
}

interface BuildStaticDesiredStateInput {
  readonly templatePath: string;
  readonly templateId?: string | undefined;
  readonly catalog: ContentCatalog;
  readonly sourceHostname: string;
  readonly protocol?: ProtocolName | undefined;
  readonly filters?: StaticPlannerFilters | undefined;
  readonly onDefaultProtocol?:
    | ((protocol: ProtocolName, reason: DefaultProtocolReason) => void)
    | undefined;
  readonly livePorts?: Partial<Record<ProtocolName, number>> | undefined;
  readonly exposedPorts?: Partial<Record<ProtocolName, number>> | undefined;
  readonly liveManifest?: Manifest | undefined;
}

export interface ProtocolPortDecision {
  readonly protocol: ProtocolName;
  readonly port: number;
  readonly source: ProtocolPortSource;
  readonly templatePort?: number | undefined;
}

interface StaticPlannerResult {
  readonly templateId: string;
  readonly desired: ApplyDesiredState;
  readonly portDecisions: readonly ProtocolPortDecision[];
  readonly skippedAssets: readonly SkippedProtocolAsset[];
}

interface PlannedAsset {
  readonly assetId: string;
  readonly modelName: string;
  readonly protocol: ProtocolName;
  readonly browsePath: string;
  readonly areaName: string;
  readonly lineName: string;
}

interface SkippedProtocolAsset {
  readonly assetId: string;
  readonly modelName: string;
  readonly protocols: readonly ProtocolName[];
  readonly areaName: string;
  readonly lineName: string;
}

interface ProtocolPortConfig {
  readonly mqtt?: { readonly port?: number };
  readonly opcua?: { readonly port?: number };
  readonly modbus?: { readonly port?: number };
  readonly s7?: { readonly port?: number };
}

interface LiveAssetTags {
  readonly browsePath: string;
  readonly tagsByMember: ReadonlyMap<string, ManifestTag>;
}

export async function buildDesiredStateFromTemplate(
  input: BuildStaticDesiredStateInput,
): Promise<StaticPlannerResult> {
  if (!input.sourceHostname.trim()) {
    throw new MiravoError(
      "sourceHostname must not be empty.",
      "Provide a valid hostname or IP address for the source server.",
    );
  }

  const parsed = await loadTemplate(input.templatePath);
  const resolvedTemplateId = templateIdForEntry(
    input.templatePath,
    parsed,
    input.templateId?.trim() || undefined,
  );
  const template = scopeTemplateAssetIds(parsed, resolvedTemplateId);
  const written = writtenAssetIds(parsed, resolvedTemplateId);
  const modelsByName = await loadReferencedModels(template, input.templatePath, input.catalog);

  const plannedAssets: PlannedAsset[] = [];
  const siblings: PlannedAsset[] = [];
  const selected = new Set<PlannedAsset>();
  const modelCounts = new Map<string, number>();
  const selectedNames = new Set<string>();
  const modbusAssets: RegisterAsset[] = [];
  const s7Assets: S7LayoutAsset[] = [];
  const skippedProtocolAssets: SkippedProtocolAsset[] = [];
  const prefixCounters = new Map<string, number>();

  for (const area of template.areas) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        const scope = resolveProtocolScope({ template, area, line, asset: assignment });
        const protocol = resolveSingleProtocol(
          area.name,
          line.name,
          assignment.model,
          scope,
          input.protocol,
          input.onDefaultProtocol,
        );
        modelCounts.set(
          assignment.model,
          (modelCounts.get(assignment.model) ?? 0) + assignment.count,
        );

        const model = modelsByName.get(assignment.model);
        if (!model) {
          throw new MiravoError(
            `Model "${assignment.model}" was not loaded for static LE planning.`,
            "Ensure the template references valid model files and retry.",
          );
        }

        for (let index = 0; index < assignment.count; index++) {
          const generatedPrefix = buildTemplateAssetPrefix(resolvedTemplateId, assignment.model);
          const counter = (prefixCounters.get(generatedPrefix) ?? 0) + 1;
          if (assignment.id === undefined) prefixCounters.set(generatedPrefix, counter);

          const assetId = assignment.id ?? buildGeneratedAssetName(generatedPrefix, counter);
          const browsePath = `${buildUNSBasePath(template, area.name, line.name)}/${written.get(assetId) ?? assetId}`;

          const members = new Map(
            Object.entries(model.members).map(([name, def]) => [name, { dataType: def.data_type }]),
          );
          for (const [name, def] of injectedMembers(template, assetId) ?? [])
            members.set(name, def);
          if (scope === undefined || scope.includes("modbus"))
            modbusAssets.push({ assetId, members });
          if (scope === undefined || scope.includes("s7")) s7Assets.push({ assetId, members });

          const asset = {
            assetId,
            modelName: assignment.model,
            areaName: area.name,
            lineName: line.name,
          };
          for (const other of scope ?? []) {
            if (other !== protocol && other !== "sparkplug")
              siblings.push({ ...asset, browsePath, protocol: other });
          }
          if (protocol === undefined) {
            skippedProtocolAssets.push({ ...asset, protocols: scope ?? [] });
          } else {
            const planned = { ...asset, browsePath, protocol };
            plannedAssets.push(planned);
            if (matchesFilters(asset, input.filters)) {
              selected.add(planned);
              selectedNames.add(asset.modelName);
            }
          }
        }
      }
    }
  }

  assertNoExplicitProtocolMismatch(
    input.filters,
    input.protocol,
    skippedProtocolAssets,
    plannedAssets.length,
  );

  const modbusAddressByMember = new Map(
    allocateRegisterBlocks(modbusAssets).entries.map((entry) => [
      `${entry.assetId}/${entry.memberName}`,
      entry.registerAddress,
    ]),
  );
  const s7LayoutByMember = new Map(
    planS7Layout(s7Assets).map((member) => [`${member.assetId}/${member.memberName}`, member]),
  );
  const devices: DesiredDevice[] = [];
  const assets: DesiredAsset[] = [];
  const commonTags = new Map<string, Set<string>>();
  const protocolPortConfig = buildProtocolPortConfig(template);
  const portDecisionByProtocol = new Map<ProtocolName, ProtocolPortDecision>();

  const sharedRoutes = siblings.filter((a) => (modelCounts.get(a.modelName) ?? 0) > 1);
  for (const asset of [...plannedAssets, ...sharedRoutes]) {
    if (!selectedNames.has(asset.modelName)) continue;
    const include = selected.has(asset);
    if (!include && asset.protocol === "sparkplug") continue;

    const model = modelsByName.get(asset.modelName);
    if (!model) continue;

    if (asset.protocol === "sparkplug")
      throw new MiravoError(
        "Sparkplug B is not supported by Litmus Edge export.",
        "Select opcua, modbus, mqtt or s7.",
      );
    const liveAsset = resolveLiveAssetTags(input.liveManifest, asset, include);
    const browsePath = liveAsset?.browsePath ?? asset.browsePath;
    const tags = buildTagsForAsset({
      asset: { ...asset, browsePath },
      model: assetModel(template, model, asset.assetId),
      modbusAddressByMember,
      s7LayoutByMember,
      liveTagsByMember: liveAsset?.tagsByMember,
    });
    const published = new Set(tags.map((tag) => tag.tagName));
    const shared = commonTags.get(asset.modelName);
    if (shared) {
      for (const name of shared) if (!published.has(name)) shared.delete(name);
    } else commonTags.set(asset.modelName, published);
    if (!include) continue;

    const resolved = resolveProtocolPort(asset.protocol, {
      template: protocolPortConfig,
      live: input.livePorts,
    });
    if (!portDecisionByProtocol.has(asset.protocol)) {
      portDecisionByProtocol.set(asset.protocol, {
        protocol: asset.protocol,
        port: resolved.port,
        source: resolved.source,
        templatePort: protocolPortConfig[asset.protocol]?.port,
      });
    }
    const endpointPort = input.exposedPorts?.[asset.protocol] ?? resolved.port;
    const leName = toLeAliasName(normalizeAssetPrefix(resolvedTemplateId, asset.assetId));
    const plantName = asset.browsePath.slice(asset.browsePath.lastIndexOf("/") + 1);
    const host = resolveSourceHost(input.sourceHostname, plantName, asset.protocol);

    devices.push({
      assetId: asset.assetId,
      modelName: asset.modelName,
      protocol: asset.protocol,
      deviceName: leName,
      browsePath,
      endpoint: { host, port: endpointPort },
      properties: buildLeDeviceHubDeviceProperties(asset.protocol, host, endpointPort),
      tags,
    });

    assets.push({
      assetId: asset.assetId,
      modelName: asset.modelName,
      dtInstanceName: leName,
      dtModelName: asset.modelName.toUpperCase(),
      boundDeviceName: leName,
      browsePath,
      areaName: asset.areaName,
      lineName: asset.lineName,
    });
  }

  const models: DesiredModel[] = [];
  for (const [modelName, published] of commonTags) {
    const model = modelsByName.get(modelName);
    if (!model) continue;
    const schema = toModelSchema(twinModel(template, model, modelName, published));
    models.push({
      name: modelName.toUpperCase(),
      omittedBindings: Object.keys(schema.members).filter(
        (name) => schema.members[name]?.kind === "variable" && !published.has(name),
      ),
      leDtJson: JSON.parse(buildLeDtJsonFromSchema(schema, template, published)) as unknown,
    });
  }

  return {
    templateId: resolvedTemplateId,
    desired: {
      template,
      devices,
      models,
      assets: assets,
    },
    portDecisions: [...portDecisionByProtocol.values()],
    skippedAssets: skippedProtocolAssets.filter((asset) => matchesFilters(asset, input.filters)),
  };
}

/** Protocols needed to cover skipped assets, in stable order. */
export function skippedAssetProtocols(skipped: readonly SkippedProtocolAsset[]): ProtocolName[] {
  const needed = new Set(skipped.flatMap((asset) => asset.protocols));
  return LE_PROTOCOL_ORDER.filter((protocol) => needed.has(protocol));
}

function matchesFilters(
  asset: Pick<PlannedAsset, "assetId" | "areaName" | "lineName">,
  filters?: StaticPlannerFilters | undefined,
): boolean {
  if (!filters) return true;
  if (filters.area && asset.areaName !== filters.area) return false;
  if (filters.line && asset.lineName !== filters.line) return false;
  if (filters.asset && asset.assetId !== filters.asset) return false;
  if (filters.assetIds && !filters.assetIds.has(asset.assetId)) return false;
  return true;
}

function assertNoExplicitProtocolMismatch(
  filters: StaticPlannerFilters | undefined,
  requestedProtocol: ProtocolName | undefined,
  skippedAssets: readonly SkippedProtocolAsset[],
  plannedCount: number,
): void {
  if (requestedProtocol === undefined || skippedAssets.length === 0) return;

  if (filters?.asset) {
    const skipped = skippedAssets.find((asset) => asset.assetId === filters.asset);
    if (!skipped) return;

    const exposed = skipped.protocols.length > 0 ? skipped.protocols.join(", ") : "no protocol";
    throw new MiravoError(
      `Asset "${skipped.assetId}" is exposed through ${exposed}, not ${requestedProtocol}.`,
      `Use ${exposed}, or spawn a new ${skipped.modelName} asset for ${requestedProtocol} and apply it with ${requestedProtocol}.`,
    );
  }

  if (plannedCount > 0) return;

  const scopeUnion = new Set<ProtocolName>();
  for (const skipped of skippedAssets) {
    for (const protocol of skipped.protocols) scopeUnion.add(protocol);
  }
  const scopeList = [...scopeUnion].sort().join(", ") || "no protocol";
  throw new MiravoError(
    `--protocol ${requestedProtocol} is not in scope for any asset (scope: ${scopeList}).`,
    `Use ${scopeList}, or scope assets to ${requestedProtocol} in the template.`,
  );
}

const DEFAULT_PROTOCOL: ProtocolName = "opcua";

type DefaultProtocolReason = "no-protocol-config" | "multiple-protocols";

function resolveSingleProtocol(
  areaName: string,
  lineName: string,
  modelName: string,
  scope: readonly ProtocolName[] | undefined,
  cliProtocol?: ProtocolName | undefined,
  onDefaultProtocol?: ((protocol: ProtocolName, reason: DefaultProtocolReason) => void) | undefined,
): ProtocolName | undefined {
  if (scope === undefined) {
    const resolved = cliProtocol ?? DEFAULT_PROTOCOL;
    if (!cliProtocol) onDefaultProtocol?.(resolved, "no-protocol-config");
    return resolved;
  }

  if (scope.length > 1) {
    if (cliProtocol) {
      return scope.includes(cliProtocol) ? cliProtocol : undefined;
    }
    if (scope.includes(DEFAULT_PROTOCOL)) {
      onDefaultProtocol?.(DEFAULT_PROTOCOL, "multiple-protocols");
      return DEFAULT_PROTOCOL;
    }
    throw new MiravoError(
      `Asset scope for model "${modelName}" at ${areaName}/${lineName} resolved to multiple protocols: ${scope.join(", ")}.`,
      `Re-run with ${scope.map((name) => `--protocol ${name}`).join(" or ")} to export that protocol's devices, or set protocol_scope to exactly one protocol.`,
    );
  }

  const protocol = scope[0];
  if (!protocol) {
    throw new MiravoError(
      `Failed to resolve protocol for model "${modelName}" at ${areaName}/${lineName}.`,
      "Provide --protocol <mqtt|opcua|modbus>.",
    );
  }

  return cliProtocol && protocol !== cliProtocol ? undefined : protocol;
}

function buildProtocolPortConfig(template: MiravoTemplate): ProtocolPortConfig {
  const config: {
    mqtt?: { port?: number };
    opcua?: { port?: number };
    modbus?: { port?: number };
    s7?: { port?: number };
  } = {};

  const protocols = template.protocols;
  if (!protocols) return config;

  if (protocols.mqtt !== undefined) {
    config.mqtt = protocols.mqtt.port !== undefined ? { port: protocols.mqtt.port } : {};
  }
  if (protocols.opcua !== undefined) {
    config.opcua = protocols.opcua.port !== undefined ? { port: protocols.opcua.port } : {};
  }
  if (protocols.modbus !== undefined) {
    config.modbus = protocols.modbus.port !== undefined ? { port: protocols.modbus.port } : {};
  }
  if (protocols.s7 !== undefined) {
    config.s7 = protocols.s7.port !== undefined ? { port: protocols.s7.port } : {};
  }

  return config;
}

function stringProperty(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function memberEuRange(
  memberDef: AssetModel["members"][string],
): readonly [number, number] | undefined {
  return "eu_range" in memberDef ? (memberDef.eu_range ?? undefined) : undefined;
}

function resolveLiveAssetTags(
  manifest: Manifest | undefined,
  asset: PlannedAsset,
  required: boolean,
): LiveAssetTags | undefined {
  if (!manifest) return undefined;

  const assetTags = manifest.tags.filter((tag) => tag.asset === asset.assetId);
  if (assetTags.length === 0) {
    return undefined;
  }

  const modelTags = assetTags.filter((tag) => tag.model === asset.modelName);
  if (modelTags.length === 0) {
    if (!required) return undefined;
    const actualModels = [...new Set(assetTags.map((tag) => tag.model))].join(", ");
    throw new MiravoError(
      `Running asset "${asset.assetId}" uses model "${actualModels}", not "${asset.modelName}".`,
      `Start Miravo with this template, or spawn a new ${asset.modelName} asset for ${asset.protocol} and apply it with ${asset.protocol}.`,
    );
  }

  const protocolTags = modelTags.filter((tag) => tag.protocols[asset.protocol] !== undefined);
  if (protocolTags.length === 0) {
    if (!required) return undefined;
    const exposedProtocols = [
      ...new Set(modelTags.flatMap((tag) => Object.keys(tag.protocols))),
    ].sort();
    const exposed = exposedProtocols.length > 0 ? exposedProtocols.join(", ") : "no protocol";
    throw new MiravoError(
      `Running asset "${asset.assetId}" is exposed through ${exposed}, not ${asset.protocol}.`,
      `Use ${exposed}, or spawn a new ${asset.modelName} asset for ${asset.protocol} and apply it with ${asset.protocol}.`,
    );
  }

  return {
    browsePath: modelTags[0]?.browsePath ?? asset.browsePath,
    tagsByMember: new Map(protocolTags.map((tag) => [tag.member, tag])),
  };
}

function buildTagsForAsset(input: {
  asset: PlannedAsset;
  model: AssetModel;
  modbusAddressByMember: ReadonlyMap<string, number>;
  s7LayoutByMember: ReadonlyMap<string, S7LayoutMember>;
  liveTagsByMember?: ReadonlyMap<string, ManifestTag> | undefined;
}): readonly DesiredTag[] {
  const memberEntries = Object.entries(input.model.members);

  switch (input.asset.protocol) {
    case "opcua":
      return memberEntries.flatMap(([memberName, memberDef]) => {
        const liveTag = input.liveTagsByMember?.get(memberName);
        if (input.liveTagsByMember && !liveTag) return [];
        const nodeId = stringProperty(liveTag?.protocols["opcua"]?.["nodeId"]);
        return [
          {
            name: nodeId ?? `ns=1;s=${input.asset.browsePath}/${memberName}`,
            tagName: memberName,
            valueType: OPCUA_VALUE_TYPE[liveTag?.dataType ?? memberDef.data_type] ?? "string",
            properties: [],
            unsPath: `${liveTag?.browsePath ?? input.asset.browsePath}/${memberName}`,
            access: liveTag?.access ?? memberDef.access,
            unit: liveTag?.unit ?? memberDef.unit,
            euRange: liveTag?.euRange ?? memberEuRange(memberDef),
          },
        ];
      });

    case "mqtt":
      return memberEntries.flatMap(([memberName, memberDef]) => {
        const liveTag = input.liveTagsByMember?.get(memberName);
        if (input.liveTagsByMember && !liveTag) return [];
        const topic = stringProperty(liveTag?.protocols["mqtt"]?.["topic"]);
        return [
          {
            name: topic ?? `${input.asset.browsePath}/${memberName}`,
            tagName: memberName,
            valueType: "string",
            properties: [],
            unsPath: `${liveTag?.browsePath ?? input.asset.browsePath}/${memberName}`,
            access: liveTag?.access ?? memberDef.access,
            unit: liveTag?.unit ?? memberDef.unit,
            euRange: liveTag?.euRange ?? memberEuRange(memberDef),
          },
        ];
      });

    case "modbus": {
      const tags: DesiredTag[] = [];
      for (const [memberName, memberDef] of memberEntries) {
        const typeInfo = dataTypeToModbus(memberDef.data_type);
        if (!typeInfo) continue;

        const addressKey = `${input.asset.assetId}/${memberName}`;
        const liveTag = input.liveTagsByMember?.get(memberName);
        if (input.liveTagsByMember && !liveTag) {
          continue;
        }
        const liveModbus = liveTag?.protocols["modbus"];
        const liveAddress = stringProperty(liveModbus?.["address"]);
        const address = liveAddress ?? input.modbusAddressByMember.get(addressKey)?.toString();
        // Members beyond the Modbus address-space limit are not exposed at runtime either.
        if (address === undefined) continue;
        const registerType = stringProperty(liveModbus?.["registerType"]) ?? typeInfo.encoding;

        tags.push({
          name: "H",
          tagName: memberName,
          valueType: MODBUS_VALUE_TYPE[registerType] ?? "float32",
          properties: [
            { Key: "address", Value: address },
            { Key: "count", Value: "1" },
            { Key: "pollingInterval", Value: "1000" },
            { Key: "endianness", Value: "AB CD" },
          ],
          unsPath: `${liveTag?.browsePath ?? input.asset.browsePath}/${memberName}`,
          access: liveTag?.access ?? memberDef.access,
          unit: liveTag?.unit ?? memberDef.unit ?? undefined,
          euRange: liveTag?.euRange ?? memberEuRange(memberDef),
        });
      }

      return tags;
    }

    case "s7":
      return buildS7Tags({
        assetId: input.asset.assetId,
        browsePath: input.asset.browsePath,
        members: memberEntries.map(([memberName, memberDef]) => ({
          memberName,
          dataType: memberDef.data_type,
          access: memberDef.access,
          unit: memberDef.unit,
          euRange: memberEuRange(memberDef),
        })),
        layoutByMember: input.s7LayoutByMember,
        liveTagsByMember: input.liveTagsByMember,
      });

    case "sparkplug":
      throw new Error(
        "Sparkplug B is not supported by Litmus Edge export. Select opcua, modbus, mqtt or s7.",
      );
    default: {
      const _never: never = input.asset.protocol;
      throw new Error(`Unknown protocol: ${_never}`);
    }
  }
}

/** The id the factory and LE markers use for this template entry (same rule as apply). */
export async function resolveTemplateEntryId(
  templatePath: string,
  catalogBundleId?: string | undefined,
): Promise<string> {
  const template = await loadTemplate(templatePath);
  return templateIdForEntry(templatePath, template, catalogBundleId?.trim() || undefined);
}

async function loadTemplate(templatePath: string): Promise<MiravoTemplate> {
  try {
    const text = await Bun.file(templatePath).text();
    return parseTemplateText(text, templatePath);
  } catch (error) {
    if (error instanceof MiravoError) throw error;
    throw new MiravoError(
      `Failed to load template "${templatePath}" for static LE planning.`,
      error instanceof Error ? error.message : "Ensure the template YAML is valid.",
    );
  }
}

async function loadReferencedModels(
  template: MiravoTemplate,
  templatePath: string,
  catalog: ContentCatalog,
): Promise<ReadonlyMap<string, AssetModel>> {
  const modelsByName = new Map<string, AssetModel>();
  const referencedModelNames = collectReferencedModels(template);
  const env = await catalog.resolveTemplateBundle(dirname(templatePath));
  const limits = resolveTemplateLimits(template);

  for (const modelName of referencedModelNames) {
    const modelPath = (await catalog.resolveModelInBundle(env.bundleRoot, modelName)).path;
    const model = await loadAssetModelFromPath(modelName, modelPath, limits.maxMembersPerModel);
    modelsByName.set(modelName, model);
  }

  return modelsByName;
}

async function loadAssetModelFromPath(
  modelName: string,
  modelPath: string,
  maxMembersPerModel?: number,
): Promise<AssetModel> {
  try {
    const text = await Bun.file(modelPath).text();
    return parseAssetModelText(text, modelPath, { maxMembersPerModel });
  } catch (error) {
    if (error instanceof MiravoError) throw error;
    throw new MiravoError(
      `Failed to load model "${modelName}" from "${modelPath}".`,
      error instanceof Error ? error.message : "Ensure the model YAML is valid.",
    );
  }
}
