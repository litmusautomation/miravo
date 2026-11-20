import { describe, expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import { encodeDeviceMarkers, encodeDTInstanceEnvSlots, parseDeviceMarkers } from "./le-markers.ts";

const isa95Template: MiravoTemplate = {
  kind: "MiravoTemplate",
  version: "1",
  name: "factory",
  namespace: { enterprise: "acme", site: "plant_1" },
  areas: [
    {
      name: "assembly",
      lines: [{ name: "line_a", assets: [{ model: "pump", count: 1, variation: 0 }] }],
    },
  ],
};

const flatTemplate: MiravoTemplate = {
  ...isa95Template,
  namespace: { prefix: "factory" },
};

const noNamespaceTemplate: MiravoTemplate = {
  ...isa95Template,
};
delete (noNamespaceTemplate as { namespace?: unknown }).namespace;

describe("encodeDTInstanceEnvSlots", () => {
  test("returns 5 KVs for ISA-95 templates", () => {
    expect(
      encodeDTInstanceEnvSlots(isa95Template, {
        areaName: "assembly",
        lineName: "l1",
        assetId: "pump-001",
      }),
    ).toEqual([
      { Key: "enterprise", Value: "acme" },
      { Key: "site", Value: "plant_1" },
      { Key: "area", Value: "assembly" },
      { Key: "line", Value: "l1" },
      { Key: "asset", Value: "pump-001" },
    ]);
  });

  test("returns 4 KVs for flat-namespace templates", () => {
    expect(
      encodeDTInstanceEnvSlots(flatTemplate, {
        areaName: "assembly",
        lineName: "l1",
        assetId: "pump-001",
      }),
    ).toEqual([
      { Key: "prefix", Value: "factory" },
      { Key: "area", Value: "assembly" },
      { Key: "line", Value: "l1" },
      { Key: "asset", Value: "pump-001" },
    ]);
  });

  test("returns [] when template is undefined", () => {
    expect(
      encodeDTInstanceEnvSlots(undefined, { areaName: "a", lineName: "l", assetId: "p" }),
    ).toEqual([]);
  });

  test("returns [] when template has no namespace", () => {
    expect(
      encodeDTInstanceEnvSlots(noNamespaceTemplate, { areaName: "a", lineName: "l", assetId: "p" }),
    ).toEqual([]);
  });

  test("returns [] when scope area or line is empty (admin path)", () => {
    expect(
      encodeDTInstanceEnvSlots(isa95Template, { areaName: "", lineName: "l", assetId: "p" }),
    ).toEqual([]);
    expect(
      encodeDTInstanceEnvSlots(isa95Template, { areaName: "a", lineName: "", assetId: "p" }),
    ).toEqual([]);
  });
});

describe("device markers pack the owner into one key", () => {
  test("miravo and uns_path round-trip through encode and parse", () => {
    const data = {
      miravoId: "instance-a",
      templateId: "smart-factory",
      assetId: "pump-001",
      unsPath: "acme/plant_1/pump-001",
    };
    const metadata = encodeDeviceMarkers(data).map((kv) => ({ Name: kv.Key, Value: kv.Value }));
    expect(metadata).toEqual([
      { Name: "miravo", Value: "instance-a:smart-factory:pump-001" },
      { Name: "uns_path", Value: "acme/plant_1/pump-001" },
    ]);
    expect(parseDeviceMarkers(metadata as never)).toEqual(data);
  });

  test("a device marker without an asset id is not Miravo's", () => {
    expect(
      parseDeviceMarkers([{ Name: "miravo", Value: "instance-a:smart-factory" }] as never),
    ).toBeUndefined();
  });
});
