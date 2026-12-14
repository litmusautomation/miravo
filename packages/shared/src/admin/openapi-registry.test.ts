import { describe, expect, test } from "bun:test";
import { ADMIN_API_PREFIX, SESSION_COOKIE_NAME } from "./constants.ts";
import { generateAdminOpenApiDocument } from "./openapi-registry.ts";

describe("admin OpenAPI registry", () => {
  test("integration apply and cleanup expose both 200 and 207 responses", () => {
    const document = generateAdminOpenApiDocument();
    const paths = document["paths"] as Record<
      string,
      Record<
        string,
        {
          responses?: Record<
            string,
            {
              description?: unknown;
              content?: Record<string, { schema?: unknown }>;
            }
          >;
        }
      >
    >;

    const applyResponses = paths[`${ADMIN_API_PREFIX}/integrations/le/apply`]?.["post"]?.responses;
    expect(typeof applyResponses?.["200"]?.description).toBe("string");
    expect(applyResponses?.["200"]?.content?.["application/json"]?.schema).toBeDefined();
    expect(typeof applyResponses?.["207"]?.description).toBe("string");
    expect(applyResponses?.["207"]?.content?.["application/json"]?.schema).toBeDefined();

    const cleanupResponses =
      paths[`${ADMIN_API_PREFIX}/integrations/le/cleanup`]?.["post"]?.responses;
    expect(typeof cleanupResponses?.["200"]?.description).toBe("string");
    expect(cleanupResponses?.["200"]?.content?.["application/json"]?.schema).toBeDefined();
    expect(typeof cleanupResponses?.["207"]?.description).toBe("string");
    expect(cleanupResponses?.["207"]?.content?.["application/json"]?.schema).toBeDefined();
  });

  test("integration apply and cleanup requests are a oneOf of a template and an asset request", () => {
    const schemas = (
      generateAdminOpenApiDocument()["components"] as {
        schemas: Record<string, { oneOf?: { required?: string[]; properties?: object }[] }>;
      }
    ).schemas;
    for (const name of ["IntegrationApplyRequest", "IntegrationCleanupRequest"]) {
      const branches = schemas[name]?.oneOf ?? [];
      expect(branches).toHaveLength(2);
      expect(branches.map((b) => b.required?.includes("templateId"))).toEqual([true, false]);
      expect(branches.map((b) => b.required?.includes("assetId"))).toEqual([false, true]);
      expect(branches.every((b) => b.required?.includes("targetId"))).toBe(true);
    }
  });

  test("Detroit drills require admin auth and bind approval to a session, proposal and asset", () => {
    const document = generateAdminOpenApiDocument();
    const paths = document["paths"] as Record<string, Record<string, { security: unknown }>>;
    const presenter = paths[`${ADMIN_API_PREFIX}/detroit/presenter`];
    for (const method of ["get", "post"]) {
      expect(presenter?.[method]?.security).toEqual([
        { AdminSessionCookie: [] },
        { AdminBasicAuth: [] },
      ]);
    }
    const { schemas } = document["components"] as {
      schemas: Record<
        string,
        {
          oneOf: {
            properties: { action: { enum: string[] } };
            required: string[];
            additionalProperties: boolean;
          }[];
        }
      >;
    };
    const approve = schemas["DetroitPresenterCommand"]?.oneOf.find((branch) =>
      branch.properties.action.enum.includes("approve"),
    );
    expect(approve?.additionalProperties).toBe(false);
    expect(approve?.required).toEqual(
      expect.arrayContaining(["runId", "requestId", "sessionId", "proposalId", "asset"]),
    );
  });

  test("integration SSE responses include the shared stream event schema", () => {
    const document = generateAdminOpenApiDocument();
    const components = document["components"] as
      | {
          schemas?: Record<string, object>;
        }
      | undefined;
    const paths = document["paths"] as Record<
      string,
      Record<
        string,
        {
          operationId?: string;
          responses?: Record<string, { content?: Record<string, object> }>;
        }
      >
    >;

    expect(components?.schemas?.["IntegrationStreamEvent"]).toBeDefined();
    expect(components?.schemas?.["IntegrationStreamLogEvent"]).toBeDefined();
    expect(paths[`${ADMIN_API_PREFIX}/integrations/le/apply/stream`]?.["post"]?.operationId).toBe(
      "integrationApplyStream",
    );
    expect(paths[`${ADMIN_API_PREFIX}/integrations/le/cleanup/stream`]?.["post"]?.operationId).toBe(
      "integrationCleanupStream",
    );
    expect(
      paths[`${ADMIN_API_PREFIX}/integrations/le/apply/stream`]?.["post"]?.responses?.["200"]
        ?.content?.["text/event-stream"],
    ).toEqual(
      expect.objectContaining({
        "x-event-schema": {
          $ref: "#/components/schemas/IntegrationStreamEvent",
        },
      }),
    );
    expect(
      paths[`${ADMIN_API_PREFIX}/integrations/le/cleanup/stream`]?.["post"]?.responses?.["200"]
        ?.content?.["text/event-stream"],
    ).toEqual(
      expect.objectContaining({
        "x-event-schema": {
          $ref: "#/components/schemas/IntegrationStreamEvent",
        },
      }),
    );
  });

  test("security schemes include session cookie and Basic Auth", () => {
    const document = generateAdminOpenApiDocument();
    const components = document["components"] as Record<string, unknown> | undefined;
    const securitySchemes = components?.["securitySchemes"] as
      | Record<string, { name?: string; scheme?: string; type?: string }>
      | undefined;

    expect(securitySchemes?.["AdminSessionCookie"]?.name).toBe(SESSION_COOKIE_NAME);
    expect(securitySchemes?.["AdminBasicAuth"]?.type).toBe("http");
    expect(securitySchemes?.["AdminBasicAuth"]?.scheme).toBe("basic");
  });

  test("bootstrap and auth status document optional auth", () => {
    const document = generateAdminOpenApiDocument();
    const paths = document["paths"] as Record<
      string,
      { get?: { security?: Array<Record<string, unknown>> } }
    >;

    expect(paths[`${ADMIN_API_PREFIX}/bootstrap`]?.get?.security).toEqual([
      {},
      { AdminSessionCookie: [] },
      { AdminBasicAuth: [] },
    ]);
    expect(paths[`${ADMIN_API_PREFIX}/auth/status`]?.get?.security).toEqual([
      {},
      { AdminSessionCookie: [] },
      { AdminBasicAuth: [] },
    ]);
  });
});
