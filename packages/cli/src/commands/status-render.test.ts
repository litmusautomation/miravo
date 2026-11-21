import { expect, test } from "bun:test";
import type { LoadedTemplate } from "@miravo/shared";
import { UsageError } from "../lib/cli-errors.ts";
import { buildAssetPayload, type StatusData } from "./status-render.ts";

function statusWith(templates: Record<string, readonly string[]>): StatusData {
  const loaded = Object.entries(templates).map(([templateId, assetIds]) => ({
    templateId,
    assetIds,
  }));
  return {
    metrics: { core: {} },
    state: { assets: loaded.flatMap((t) => t.assetIds.map((id) => ({ id, model: "chiller" }))) },
    templates: loaded as unknown as LoadedTemplate[],
  } as unknown as StatusData;
}

test("status --asset finds an asset by the id its template wrote", () => {
  const { payload, found } = buildAssetPayload(
    statusWith({ "smart-factory": ["smart-factory-chiller-001"] }),
    "chiller-001",
  );
  expect(found).toBe(true);
  expect(payload).toMatchObject({
    asset: { id: "smart-factory-chiller-001" },
    templateId: "smart-factory",
  });
});

test("status --asset rejects a short id two templates share, listing the full ids", () => {
  const data = statusWith({
    "smart-factory": ["smart-factory-chiller-001"],
    "pharma-cleanroom": ["pharma-cleanroom-chiller-001"],
  });
  expect(() => buildAssetPayload(data, "chiller-001")).toThrow(
    new UsageError(
      'Asset "chiller-001" is in more than one loaded template: smart-factory-chiller-001, pharma-cleanroom-chiller-001.',
      'Use the full id, for example "smart-factory-chiller-001".',
    ),
  );
});
