import { describe, expect, test } from "bun:test";
import type { UNSValue } from "@miravo/shared";
import { serializePayload } from "./payload.ts";

function decodePayload(buffer: Buffer): Record<string, unknown> {
  return JSON.parse(buffer.toString("utf8")) as Record<string, unknown>;
}

describe("serializePayload", () => {
  test("numeric value with base metadata serializes to flat JSON", () => {
    const value: UNSValue = {
      value: 1750,
      timestamp: 42,
      quality: "good",
      metadata: {
        unit: "rpm",
        assetId: "pump-001",
        model: "pump",
        dataType: "Double",
      },
    };

    const payload = decodePayload(serializePayload(value, value.timestamp));
    expect(payload).toEqual({
      value: 1750,
      timestamp: 42,
      quality: "good",
      unit: "rpm",
      assetId: "pump-001",
      model: "pump",
      dataType: "Double",
    });
  });

  test("full metadata includes access, euRange, and kind", () => {
    const value: UNSValue = {
      value: 1750,
      timestamp: 42,
      quality: "good",
      metadata: {
        unit: "rpm",
        assetId: "pump-001",
        model: "pump",
        dataType: "Double",
        access: "readwrite",
        euRange: [0, 3000],
        kind: "variable",
      },
    };

    const payload = decodePayload(serializePayload(value, value.timestamp));
    expect(payload).toEqual({
      value: 1750,
      timestamp: 42,
      quality: "good",
      unit: "rpm",
      assetId: "pump-001",
      model: "pump",
      dataType: "Double",
      access: "readwrite",
      euRange: [0, 3000],
      kind: "variable",
    });
  });

  test("externalTs overrides entry.timestamp in the wire payload", () => {
    const value: UNSValue = {
      value: 100,
      timestamp: 42,
      quality: "good",
      metadata: { unit: "rpm", assetId: "pump-001", model: "pump", dataType: "Double" },
    };

    const externalTs = 1_710_000_042_000;
    const payload = decodePayload(serializePayload(value, externalTs));
    expect(payload["timestamp"]).toBe(externalTs);
  });

  test("entry with no metadata produces only value, timestamp, and quality", () => {
    const value: UNSValue = {
      value: 99.5,
      timestamp: 10,
      quality: "uncertain",
    };

    const payload = decodePayload(serializePayload(value, 1_000_010_000));
    expect(payload).toEqual({
      value: 99.5,
      timestamp: 1_000_010_000,
      quality: "uncertain",
    });
  });
});
