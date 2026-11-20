import { describe, expect, test } from "bun:test";
import {
  IntegrationTargetCreateRequestSchema,
  IntegrationTargetListResponseSchema,
  IntegrationTargetSchema,
} from "./integration-target.ts";

const validResponse = {
  id: "target-001",
  integrationId: "litmus-edge",
  label: "Edge HQ",
  hostname: "edge.example.com",
  apiTokenSet: true,
  sourceHostname: "miravo.local",
};

describe("IntegrationTargetSchema (response)", () => {
  test("accepts a response with apiTokenSet boolean", () => {
    const parsed = IntegrationTargetSchema.safeParse(validResponse);
    expect(parsed.success).toBe(true);
  });

  test("rejects a response that leaks apiToken", () => {
    const leak = { ...validResponse, apiToken: "secret" };
    const parsed = IntegrationTargetSchema.safeParse(leak);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.code === "unrecognized_keys")).toBe(true);
    }
  });

  test("rejects a response missing apiTokenSet", () => {
    const { apiTokenSet: _omit, ...partial } = validResponse;
    const parsed = IntegrationTargetSchema.safeParse(partial);
    expect(parsed.success).toBe(false);
  });
});

describe("IntegrationTargetListResponseSchema", () => {
  test("accepts a list of valid targets", () => {
    const parsed = IntegrationTargetListResponseSchema.safeParse({ targets: [validResponse] });
    expect(parsed.success).toBe(true);
  });

  test("rejects when any target leaks apiToken", () => {
    const parsed = IntegrationTargetListResponseSchema.safeParse({
      targets: [{ ...validResponse, apiToken: "secret" }],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("IntegrationTargetCreateRequestSchema (request)", () => {
  test("requires apiToken on create", () => {
    const parsed = IntegrationTargetCreateRequestSchema.safeParse({
      integrationId: "litmus-edge",
      label: "Edge HQ",
      hostname: "edge.example.com",
      sourceHostname: "miravo.local",
    });
    expect(parsed.success).toBe(false);
  });

  test("accepts a complete create request and applies integrationId default", () => {
    const parsed = IntegrationTargetCreateRequestSchema.safeParse({
      label: "Edge HQ",
      hostname: "edge.example.com",
      apiToken: "secret",
      sourceHostname: "miravo.local",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.integrationId).toBe("litmus-edge");
      expect(parsed.data.apiToken).toBe("secret");
    }
  });
});
