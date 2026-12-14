import { describe, expect, test } from "bun:test";
import type { MiravoTemplate, ModelSchema } from "@miravo/shared";
import { buildLeDtJsonFromSchema } from "./catalog-le-dt.ts";

function parseExport(json: string): {
  staticAttributes: { key: string; value: string }[];
  dynamicAttributes: { name: string; dataType: string; schemaId: string; skipParentKey: boolean }[];
  hierarchyNodes: Array<{
    id: string;
    name: string;
    parentId: string | null;
    isFolder: boolean;
    attributeType: string | null;
  }>;
  transformationBackup: { ID: string; Name: string; Schema: string; SchemaType: string }[] | null;
} {
  const payload = JSON.parse(json) as [
    {
      staticAttributes: { key: string; value: string }[];
      dynamicAttributes: {
        name: string;
        dataType: string;
        schemaId: string;
        skipParentKey: boolean;
      }[];
      hierarchyNodes: Array<{
        id: string;
        name: string;
        parentId: string | null;
        isFolder: boolean;
        attributeType: string | null;
      }>;
      transformationBackup:
        | { ID: string; Name: string; Schema: string; SchemaType: string }[]
        | null;
    },
  ];
  return payload[0];
}

const modelSchema: ModelSchema = {
  name: "pump",
  description: "Pump model",
  parameters: {},
  members: {
    serial: {
      kind: "property",
      dataType: "String",
      access: "read",
      unit: null,
      euRange: null,
      default: "P-001",
    },
    rpm: {
      kind: "variable",
      dataType: "Float",
      access: "read",
      unit: null,
      euRange: null,
      default: null,
    },
  },
  methods: {},
  faults: [],
  lifecycle: null,
};

const namespacedTemplate: MiravoTemplate = {
  kind: "MiravoTemplate",
  version: "1",
  name: "factory",
  namespace: { enterprise: "acme", site: "plant_1" },
  areas: [
    {
      name: "area_a",
      lines: [{ name: "line_a", assets: [{ model: "pump", count: 1, variation: 0 }] }],
    },
  ],
};

function folderNames(exported: ReturnType<typeof parseExport>): string[] {
  return exported.hierarchyNodes.filter((node) => node.isFolder).map((node) => node.name);
}

function childAttrNames(exported: ReturnType<typeof parseExport>, folderName: string): string[] {
  const folder = exported.hierarchyNodes.find((n) => n.isFolder && n.name === folderName);
  if (!folder) return [];
  return exported.hierarchyNodes
    .filter((n) => !n.isFolder && n.parentId === folder.id)
    .map((n) => n.name);
}

describe("catalog LE DT export", () => {
  test("includes Miravo marker placeholders in single-model export", () => {
    const exported = parseExport(buildLeDtJsonFromSchema(modelSchema));
    const markerValues = new Map(exported.staticAttributes.map((attr) => [attr.key, attr.value]));

    expect(markerValues.get("miravo")).toBe("__miravo_placeholder__");
    expect(markerValues.get("uns_path")).toBe("__miravo_placeholder__");
    expect(markerValues.get("serial")).toBe("P-001");
  });

  test("extracts DeviceHub alias value payloads for dynamic attributes", () => {
    const exported = parseExport(buildLeDtJsonFromSchema(modelSchema));
    const [dynamicAttr] = exported.dynamicAttributes;
    const [transform] = exported.transformationBackup ?? [];

    // DeviceHub publishes JSON envelopes; dataType stays "json" so the
    // per-variable JSON selector xform can extract `value`, and
    // skipParentKey=true folds the selector's outer key into the hierarchy.
    expect(dynamicAttr?.dataType).toBe("json");
    expect(dynamicAttr?.skipParentKey).toBe(true);
    expect(transform?.Schema).toBe('{"rpm":"$.value"}');
    expect(transform?.SchemaType).toBe("json");
    expect(dynamicAttr?.schemaId).toBe(transform?.ID);
  });

  test("emits one selector transformation per variable, named after the variable", () => {
    const exported = parseExport(
      buildLeDtJsonFromSchema({
        ...modelSchema,
        members: {
          rpm: {
            kind: "variable",
            dataType: "Float",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
          status: {
            kind: "variable",
            dataType: "Boolean",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
        },
      }),
    );

    const backups = exported.transformationBackup ?? [];
    expect(backups).toHaveLength(2);
    const byName = new Map(backups.map((t) => [t.Name, t]));
    expect(byName.get("rpm")?.Schema).toBe('{"rpm":"$.value"}');
    expect(byName.get("status")?.Schema).toBe('{"status":"$.value"}');
    expect(byName.get("rpm")?.SchemaType).toBe("json");
    expect(byName.get("status")?.SchemaType).toBe("json");

    for (const a of exported.dynamicAttributes) {
      const matched = byName.get(a.name);
      if (!matched) throw new Error(`no transformation for ${a.name}`);
      expect(a.schemaId).toBe(matched.ID);
    }
  });

  test("every variable emits dataType=json so the value transform can extract the scalar", () => {
    const exported = parseExport(
      buildLeDtJsonFromSchema({
        ...modelSchema,
        members: {
          b: {
            kind: "variable",
            dataType: "Boolean",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
          i: {
            kind: "variable",
            dataType: "Int32",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
          f: {
            kind: "variable",
            dataType: "Float",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
          s: {
            kind: "variable",
            dataType: "String",
            access: "read",
            unit: null,
            euRange: null,
            default: null,
          },
        },
      }),
    );
    expect(exported.dynamicAttributes.map((attr) => [attr.name, attr.dataType])).toEqual([
      ["b", "json"],
      ["i", "json"],
      ["f", "json"],
      ["s", "json"],
    ]);
  });

  test("groups properties under metadata and read variables under measurements", () => {
    const exported = parseExport(buildLeDtJsonFromSchema(modelSchema));
    expect(folderNames(exported)).toEqual(["metadata", "measurements"]);
    expect(exported.hierarchyNodes.some((node) => node.name === "info")).toBe(false);
    const metadataLeaves = childAttrNames(exported, "metadata");
    expect(metadataLeaves).toContain("serial");
    for (const marker of ["miravo", "uns_path"]) {
      expect(metadataLeaves).not.toContain(marker);
    }
    expect(childAttrNames(exported, "measurements")).toEqual(["rpm"]);
  });

  test("groups readwrite and write variables under controls", () => {
    const exported = parseExport(
      buildLeDtJsonFromSchema({
        ...modelSchema,
        members: {
          ...modelSchema.members,
          speed_setpoint: {
            kind: "variable",
            dataType: "Float",
            access: "readwrite",
            unit: null,
            euRange: null,
            default: null,
          },
          reset: {
            kind: "variable",
            dataType: "Boolean",
            access: "write",
            unit: null,
            euRange: null,
            default: null,
          },
        },
      }),
    );

    expect(folderNames(exported)).toEqual(["metadata", "measurements", "controls"]);
    expect(childAttrNames(exported, "measurements")).toEqual(["rpm"]);
    expect(childAttrNames(exported, "controls").sort()).toEqual(["reset", "speed_setpoint"]);
  });

  test("omits unpublished folders without shifting surviving controls or dropping metadata", () => {
    const control = {
      kind: "variable",
      dataType: "Float",
      access: "readwrite",
      unit: null,
      euRange: null,
      default: null,
    } as const;
    const schema = {
      ...modelSchema,
      members: { ...modelSchema.members, pressure: control, speed: control },
    };
    const exported = parseExport(buildLeDtJsonFromSchema(schema, undefined, new Set(["speed"])));
    expect(folderNames(exported)).toEqual(["metadata", "controls"]);
    expect(childAttrNames(exported, "metadata")).toEqual(["serial"]);
    expect(childAttrNames(exported, "controls")).toEqual(["speed"]);
    expect(exported.hierarchyNodes.find((n) => n.name === "controls")).toMatchObject({
      position: 2,
    });
    expect(exported.hierarchyNodes.find((n) => n.name === "speed")).toMatchObject({ position: 1 });
  });

  test("adds env slot placeholders when template is provided", () => {
    const exported = parseExport(buildLeDtJsonFromSchema(modelSchema, namespacedTemplate));
    const staticValues = new Map(exported.staticAttributes.map((attr) => [attr.key, attr.value]));

    expect(staticValues.get("enterprise")).toBe("<>");
    expect(staticValues.get("site")).toBe("<>");
    expect(staticValues.get("area")).toBe("<>");
    expect(staticValues.get("line")).toBe("<>");
  });

  test("omits env slot placeholders without template", () => {
    const exported = parseExport(buildLeDtJsonFromSchema(modelSchema));
    const staticKeys = exported.staticAttributes.map((attr) => attr.key);

    expect(staticKeys).not.toContain("enterprise");
    expect(staticKeys).not.toContain("site");
    expect(staticKeys).not.toContain("area");
    expect(staticKeys).not.toContain("line");
  });
});
