import { describe, expect, test } from "bun:test";
import type { MiravoTemplate } from "../types.ts";
import { getNamespaceSlots, resolveNamespaceValues } from "./uns-context.ts";

const baseTemplate = {
  kind: "MiravoTemplate",
  version: "1",
  name: "factory",
  areas: [
    {
      name: "area_a",
      lines: [{ name: "line_a", assets: [{ model: "pump", count: 1, variation: 0 }] }],
    },
  ],
} satisfies MiravoTemplate;

describe("UNS env context", () => {
  test("returns ISA-95 env slots", () => {
    expect(
      getNamespaceSlots({
        ...baseTemplate,
        namespace: { enterprise: "acme", site: "plant_1" },
      }),
    ).toEqual([
      { key: "enterprise", placeholder: "<>" },
      { key: "site", placeholder: "<>" },
      { key: "area", placeholder: "<>" },
      { key: "line", placeholder: "<>" },
      { key: "asset", placeholder: "<>" },
    ]);
  });

  test("returns flat env slots", () => {
    expect(getNamespaceSlots({ ...baseTemplate, namespace: { prefix: "factory" } })).toEqual([
      { key: "prefix", placeholder: "<>" },
      { key: "area", placeholder: "<>" },
      { key: "line", placeholder: "<>" },
      { key: "asset", placeholder: "<>" },
    ]);
  });

  test("returns no slots without namespace", () => {
    expect(getNamespaceSlots(baseTemplate)).toEqual([]);
  });

  test("resolves ISA-95 env values", () => {
    expect(
      resolveNamespaceValues(
        { ...baseTemplate, namespace: { enterprise: "acme", site: "plant_1" } },
        { areaName: "assembly", lineName: "line_1", assetId: "pump-001" },
      ),
    ).toEqual([
      { key: "enterprise", value: "acme" },
      { key: "site", value: "plant_1" },
      { key: "area", value: "assembly" },
      { key: "line", value: "line_1" },
      { key: "asset", value: "pump-001" },
    ]);
  });

  test("resolves flat env values", () => {
    expect(
      resolveNamespaceValues(
        { ...baseTemplate, namespace: { prefix: "factory" } },
        { areaName: "assembly", lineName: "line_1", assetId: "pump-001" },
      ),
    ).toEqual([
      { key: "prefix", value: "factory" },
      { key: "area", value: "assembly" },
      { key: "line", value: "line_1" },
      { key: "asset", value: "pump-001" },
    ]);
  });

  test("returns no values without namespace", () => {
    expect(
      resolveNamespaceValues(baseTemplate, {
        areaName: "area_a",
        lineName: "line_a",
        assetId: "pump-001",
      }),
    ).toEqual([]);
  });

  test("throws on empty scope values", () => {
    const template = { ...baseTemplate, namespace: { prefix: "factory" } };

    expect(() =>
      resolveNamespaceValues(template, { areaName: "", lineName: "line_1", assetId: "pump-001" }),
    ).toThrow("areaName");
    expect(() =>
      resolveNamespaceValues(template, { areaName: "area_a", lineName: "", assetId: "pump-001" }),
    ).toThrow("lineName");
    expect(() =>
      resolveNamespaceValues(template, { areaName: "area_a", lineName: "line_1", assetId: "" }),
    ).toThrow("assetId");
  });
});
