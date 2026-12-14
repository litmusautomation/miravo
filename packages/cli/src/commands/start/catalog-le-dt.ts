/**
 * Generates Litmus Edge Digital Twin import JSON from Miravo models.
 *
 * The output matches the format produced by LE's `ExportModel` GraphQL mutation
 * and can be imported directly via `ImportModel` or the LE UI.
 *
 * Model export mapping (`buildLeDtJsonFromSchema`):
 *  - kind: property       → LE static attributes (placeholder values)
 *  - kind: variable (r/rw)→ LE dynamic attributes via topicExpression devicehub.alias.{device}.<member>
 *  - LE parameters        → wiring placeholders only ({device})
 *  - Methods/faults/lifecycle are not exported
 */

import { getNamespaceSlots, type MiravoTemplate, type ModelSchema } from "@miravo/shared";
import { MIRAVO_MARKER_KEY, UNS_PATH_KEY } from "../../lib/le/le-markers.ts";

// dataType is "json" because DeviceHub publishes JSON envelopes
// ({value, datatype, timestamp, ...}) on `devicehub.alias.<device>.<tag>`.
// Each variable owns a JSON-selector transformation `{"<name>":"$.value"}`
// and skipParentKey=true, so the twin output renders a typed scalar at
// `<folder>.<name>` instead of `{<name>: ...}`. Setting a primitive dataType
// makes LE parse the whole envelope as that primitive and store zero.
// Requires LE 4.0.10+ for `skipParentKey` support — older firmware ignores
// the flag and renders the wrapped object form.

const ZERO = "00000000-0000-0000-0000-000000000000";
const MIRAVO_MARKER_PLACEHOLDER = "__miravo_placeholder__";

const HIDDEN_HIERARCHY_KEYS = new Set([MIRAVO_MARKER_KEY, UNS_PATH_KEY]);

interface StaticAttr {
  readonly id: string;
  readonly parentId: string;
  readonly modelId: string;
  readonly instanceId: string;
  readonly key: string;
  readonly value: string;
  readonly type: number;
}

function dedupeByKey(attrs: readonly StaticAttr[]): StaticAttr[] {
  const seen = new Map<string, StaticAttr>();
  for (const attr of attrs) {
    if (!seen.has(attr.key)) seen.set(attr.key, attr);
  }
  return [...seen.values()];
}

function createStaticAttr(modelId: string, key: string, value: string): StaticAttr {
  return {
    id: crypto.randomUUID(),
    parentId: ZERO,
    modelId,
    instanceId: ZERO,
    key,
    value,
    type: 0,
  };
}

function buildMiravoMarkerPlaceholders(modelId: string): StaticAttr[] {
  return [
    createStaticAttr(modelId, MIRAVO_MARKER_KEY, MIRAVO_MARKER_PLACEHOLDER),
    createStaticAttr(modelId, UNS_PATH_KEY, MIRAVO_MARKER_PLACEHOLDER),
  ];
}

export function buildLeDtJsonFromSchema(
  schema: ModelSchema,
  template?: MiravoTemplate,
  published?: ReadonlySet<string>,
): string {
  const modelId = crypto.randomUUID();

  // Placeholders must live on the model — instances inherit static attrs
  // declared at instance-creation time only. Dedupe by key as a defensive
  // guard so a future schema-layer regression cannot ship duplicate static
  // attrs to LE; env slots take precedence over property members.
  const staticAttributes = dedupeByKey([
    ...buildMiravoMarkerPlaceholders(modelId),
    ...(template?.namespace
      ? getNamespaceSlots(template).map((slot) =>
          createStaticAttr(modelId, slot.key, slot.placeholder),
        )
      : []),
    ...Object.entries(schema.members)
      .filter(([, m]) => m.kind === "property")
      .map(([key, m]) =>
        createStaticAttr(modelId, key, m.default != null ? String(m.default) : "<>"),
      ),
  ]);

  const variables = Object.entries(schema.members)
    .filter(([, m]) => m.kind === "variable")
    .map(([name, m]) => ({
      id: crypto.randomUUID(),
      transformId: crypto.randomUUID(),
      name,
      unit: m.unit ?? "",
    }));

  const bound = published ? variables.filter((v) => published.has(v.name)) : variables;
  const dynamicAttributes = bound.map((v) => ({
    id: v.id,
    modelId,
    parentId: ZERO,
    instanceId: ZERO,
    topic: "",
    name: v.name,
    unit: v.unit,
    dataType: "json",
    schemaId: v.transformId,
    skipParentKey: true,
    topicExpression: `devicehub.alias.{device}.${v.name}`,
  }));

  const nodes = buildHierarchy(modelId, schema.members, staticAttributes, variables).filter(
    (node) =>
      !published || node["attributeType"] !== "dynamic" || published.has(String(node["name"])),
  );

  const parents = new Set(nodes.map((node) => node["parentId"]));
  const hierarchyNodes = nodes.filter((node) => !node["isFolder"] || parents.has(node["id"]));

  return JSON.stringify(
    [
      {
        id: modelId,
        assets: "ASSET",
        name: schema.name.toUpperCase(),
        description: schema.description ?? "",
        image: null,
        dynamicAttributes,
        staticAttributes,
        hierarchyNodes,
        transformationBackup:
          bound.length > 0
            ? bound.map((v) => ({
                ID: v.transformId,
                ModelID: modelId,
                InstanceID: ZERO,
                Name: v.name,
                Schema: `{"${v.name}":"$.value"}`,
                SchemaType: "json",
              }))
            : null,
        parameters: [{ name: "device", value: "miravo" }],
        isUNS: false,
        connectorName: "",
        version: 0,
      },
    ],
    null,
    2,
  );
}

function buildHierarchy(
  modelId: string,
  members: ModelSchema["members"],
  staticAttrs: ReadonlyArray<{ id: string; key: string }>,
  dynamicAttrs: ReadonlyArray<{ id: string; name: string }>,
): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  let rootPos = 0;

  const visibleStatics = staticAttrs.filter((a) => !HIDDEN_HIERARCHY_KEYS.has(a.key));
  rootPos = pushFolder(nodes, modelId, rootPos, "metadata", visibleStatics, "static");

  const measurements = dynamicAttrs.filter((attr) => members[attr.name]?.access === "read");
  rootPos = pushFolder(nodes, modelId, rootPos, "measurements", measurements, "dynamic");

  const controls = dynamicAttrs.filter((attr) => {
    const access = members[attr.name]?.access;
    return access === "readwrite" || access === "write";
  });
  pushFolder(nodes, modelId, rootPos, "controls", controls, "dynamic");

  return nodes;
}

function pushFolder(
  nodes: Array<Record<string, unknown>>,
  modelId: string,
  rootPos: number,
  name: string,
  attrs: ReadonlyArray<{ id: string; key?: string; name?: string }>,
  attributeType: string,
): number {
  if (attrs.length === 0) return rootPos;

  const folderId = crypto.randomUUID();
  nodes.push(hFolder(folderId, modelId, rootPos, name));
  let pos = 0;
  for (const attr of attrs) {
    nodes.push(
      hLeaf(modelId, pos++, folderId, attr.key ?? attr.name ?? "", attr.id, attributeType),
    );
  }
  return rootPos + 1;
}

function hFolder(
  id: string,
  modelId: string,
  position: number,
  name: string,
): Record<string, unknown> {
  return {
    id,
    modelId,
    position,
    parentId: null,
    name,
    isFolder: true,
    attributeId: null,
    attributeType: null,
    nodeType: "folder",
  };
}

function hLeaf(
  modelId: string,
  position: number,
  parentId: string,
  name: string,
  attributeId: string,
  attributeType: string,
): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    modelId,
    position,
    parentId,
    name,
    isFolder: false,
    attributeId,
    attributeType,
    nodeType: "attribute",
  };
}
