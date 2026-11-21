import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { ErrorEnvelopeSchema } from "@miravo/shared/admin";
import { listIntegrationOperations } from "../../le/le-integration-operations.ts";
import { handleApply } from "./apply.ts";

const engine = {
  getState: () => ({
    factoryName: "factory-a",
    assets: [
      { id: "pump-001", model: "pump" },
      { id: "solo-001", model: "sensor" },
    ],
  }),
  getLoadedTemplates: () => [
    {
      templateId: "smart-factory",
      templateName: "Smart Factory",
      templatePath: "/x/smart.miravo.yaml",
      assetIds: ["pump-001"],
      models: [],
      areas: [],
    },
  ],
  getAvailableAdapters: () => [],
} as unknown as Parameters<typeof handleApply>[3];

async function apply(body: unknown) {
  const response = await handleApply(body, {} as ContentCatalog, undefined, engine);
  return { status: response.status, body: ErrorEnvelopeSchema.parse(await response.json()) };
}

describe("integration apply refuses what is not running", () => {
  test("a template that is not loaded is rejected with the running list", async () => {
    const { status, body } = await apply({ targetId: "env-1", templateId: "other" });
    expect(status).toBe(400);
    expect(body.code).toBe("INVALID_REQUEST");
    expect(body.message).toBe('Template "other" is not running.');
    expect(body.hint).toContain("smart-factory");
  });

  test("an asset that is not running is rejected", async () => {
    const { status, body } = await apply({ targetId: "env-1", assetId: "ghost", protocol: "mqtt" });
    expect(status).toBe(400);
    expect(body.message).toBe('Asset "ghost" is not running.');
  });

  test("an asset owned by a loaded template must be applied via the template", async () => {
    const { status, body } = await apply({
      targetId: "env-1",
      assetId: "pump-001",
      protocol: "mqtt",
    });
    expect(status).toBe(400);
    expect(body.message).toBe('Asset "pump-001" belongs to template "smart-factory".');
  });

  test("a request naming both template and asset is invalid", async () => {
    const { status } = await apply({
      targetId: "env-1",
      templateId: "smart-factory",
      assetId: "solo-001",
    });
    expect(status).toBe(400);
  });
});

const PUMP_MODEL = `schema_version: "2"
model:
  name: pump
members:
  rpm:
    kind: variable
    data_type: Float
    access: read
`;

const TEMPLATE = `kind: MiravoTemplate
version: "1"
name: smart-factory
protocols:
  mqtt: {}
areas:
  - name: area_a
    lines:
      - name: line_a
        assets:
          - model: pump
            id: pump-a
          - model: pump
            id: pump-b
`;

interface FakeLe {
  readonly url: string;
  readonly createdDevices: string[];
  stop(): void;
}

/** A DeviceHub that answers the apply flow by GraphQL operation name. */
function startFakeLe(onListDevices?: () => void): FakeLe {
  const createdDevices: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { query, variables } = (await request.json()) as {
        query: string;
        variables?: { input?: { Name?: string } };
      };
      const data = (value: Record<string, unknown>) => Response.json({ data: value });
      if (query.includes("ListDriverGroups")) {
        return data({
          ListDriverGroups: [{ ID: "g1", Name: "g", Drivers: [{ ID: "d1", Name: "MQTT Client" }] }],
        });
      }
      if (query.includes("ListDevices")) {
        onListDevices?.();
        return data({ ListDevices: [] });
      }
      if (query.includes("CreateDevice")) {
        const name = variables?.input?.Name ?? "";
        createdDevices.push(name);
        return data({
          CreateDevice: {
            ID: `id-${name}`,
            Name: name,
            DriverID: "d1",
            Properties: [],
            MetaData: [],
            Description: "",
          },
        });
      }
      if (query.includes("CreateRegisters")) return data({ CreateRegisters: [] });
      if (query.includes("StartDevices")) return data({ StartDevices: true });
      return data({});
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    createdDevices,
    stop: () => void server.stop(true),
  };
}

describe("integration apply of a running template", () => {
  let home = "";
  let work = "";
  let previousHome: string | undefined;
  let le: FakeLe;

  beforeEach(async () => {
    previousHome = Bun.env["MIRAVO_HOME"];
    home = await mkdtemp(join(tmpdir(), "miravo-apply-test-home-"));
    work = await mkdtemp(join(tmpdir(), "miravo-apply-test-work-"));
    Bun.env["MIRAVO_HOME"] = home;
    await mkdir(join(home, "integrations"), { recursive: true });
    le = startFakeLe();
    await Bun.write(
      join(home, "integrations", "targets.json"),
      JSON.stringify({
        targets: [
          {
            id: "env-1",
            integrationId: "litmus-edge",
            label: "Prod LE",
            hostname: le.url,
            apiToken: "token",
            sourceHostname: "miravo.local",
          },
        ],
      }),
    );
    await Bun.write(join(work, "smart.miravo.yaml"), TEMPLATE);
    await Bun.write(join(work, "pump.asset.yaml"), PUMP_MODEL);
  });

  afterEach(async () => {
    le.stop();
    if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
    else Bun.env["MIRAVO_HOME"] = previousHome;
    await rm(home, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  });

  test("applies only the live assets and records factory, template and target", async () => {
    const runningEngine = {
      getState: () => ({
        factoryName: "factory-a",
        assets: [{ id: "smart-factory-pump-a", model: "pump" }],
      }),
      getLoadedTemplates: () => [
        {
          templateId: "smart-factory",
          templateName: "Smart Factory",
          templatePath: join(work, "smart.miravo.yaml"),
          assetIds: ["smart-factory-pump-a"],
          models: [],
          areas: [],
        },
      ],
      getAvailableAdapters: () => [],
    } as unknown as Parameters<typeof handleApply>[3];
    const catalog = new ContentCatalog({ cwd: work, miravoHome: join(work, ".miravo-home") });

    const response = await handleApply(
      { targetId: "env-1", templateId: "smart-factory", scope: ["devices"] },
      catalog,
      undefined,
      runningEngine,
    );

    expect(response.status).toBe(200);
    expect(le.createdDevices).toEqual(["smart_factory_pump_a"]);
    const { operations } = await listIntegrationOperations();
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      operationType: "apply",
      status: "success",
      factoryName: "factory-a",
      templateId: "smart-factory",
      targetId: "env-1",
      targetLabel: "Prod LE",
    });
    expect(operations[0]?.assetId).toBeUndefined();
  });

  test("refuses before any LE write when the template is unloaded during planning", async () => {
    le.stop();
    let loaded = true;
    le = startFakeLe(() => {
      loaded = false;
    });
    await Bun.write(
      join(home, "integrations", "targets.json"),
      JSON.stringify({
        targets: [
          {
            id: "env-1",
            integrationId: "litmus-edge",
            label: "Prod LE",
            hostname: le.url,
            apiToken: "token",
            sourceHostname: "miravo.local",
          },
        ],
      }),
    );
    const racingEngine = {
      getState: () => ({
        factoryName: "factory-a",
        assets: [{ id: "smart-factory-pump-a", model: "pump" }],
      }),
      getLoadedTemplates: () =>
        loaded
          ? [
              {
                templateId: "smart-factory",
                templateName: "Smart Factory",
                templatePath: join(work, "smart.miravo.yaml"),
                assetIds: ["smart-factory-pump-a"],
                models: [],
                areas: [],
              },
            ]
          : [],
      getAvailableAdapters: () => [],
    } as unknown as Parameters<typeof handleApply>[3];
    const catalog = new ContentCatalog({ cwd: work, miravoHome: join(work, ".miravo-home") });

    const response = await handleApply(
      { targetId: "env-1", templateId: "smart-factory", scope: ["devices"] },
      catalog,
      undefined,
      racingEngine,
    );

    expect(response.status).toBe(400);
    expect(ErrorEnvelopeSchema.parse(await response.json()).message).toBe(
      'Template "smart-factory" is not running.',
    );
    expect(le.createdDevices).toEqual([]);
  });
});
