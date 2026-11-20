import { describe, expect, test } from "bun:test";
import {
  IntegrationApplyRequestSchema,
  IntegrationCleanupRequestSchema,
} from "./integration-operation.ts";

describe("IntegrationApplyRequestSchema", () => {
  test("accepts a running template id or a standalone asset id", () => {
    expect(
      IntegrationApplyRequestSchema.safeParse({ targetId: "t", templateId: "smart-factory" })
        .success,
    ).toBe(true);
    expect(
      IntegrationApplyRequestSchema.safeParse({
        targetId: "t",
        assetId: "pump-001",
        protocol: "modbus",
      }).success,
    ).toBe(true);
  });
});

describe("subject request error messages", () => {
  const SUBJECT_MESSAGE =
    "Provide exactly one of 'templateId' (a running template) or 'assetId' (a running standalone asset).";

  test("a request naming neither or both subjects gets the exactly-one message", () => {
    const neither = IntegrationApplyRequestSchema.safeParse({ targetId: "t" });
    const both = IntegrationApplyRequestSchema.safeParse({
      targetId: "t",
      templateId: "a",
      assetId: "b",
    });
    for (const result of [neither, both]) {
      expect(result.success).toBe(false);
      expect(result.error?.issues.map((i) => i.message)).toEqual([SUBJECT_MESSAGE]);
    }
  });

  test("a field error in a request with one subject is reported, not the subject message", () => {
    const result = IntegrationCleanupRequestSchema.safeParse({ targetId: "", templateId: "x" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["targetId"]);
    expect(result.error?.issues[0]?.message).not.toBe(SUBJECT_MESSAGE);
  });
});

describe("IntegrationCleanupRequestSchema", () => {
  test("requires exactly one of templateId or assetId", () => {
    expect(
      IntegrationCleanupRequestSchema.safeParse({ targetId: "t", templateId: "x" }).success,
    ).toBe(true);
    expect(IntegrationCleanupRequestSchema.safeParse({ targetId: "t" }).success).toBe(false);
    expect(
      IntegrationCleanupRequestSchema.safeParse({ targetId: "t", templateId: "x", assetId: "y" })
        .success,
    ).toBe(false);
  });
});
