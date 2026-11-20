import { describe, expect, test } from "bun:test";
import { IntegrationStreamEventSchema } from "../admin/index.ts";
import { RuntimeSnapshotSchema, WSMessageSchema } from "./bootstrap.ts";
import { AssetModelSchema } from "./model-schema.ts";
import { AdapterMetricsSchema } from "./protocol.ts";
import { SparkplugProtocolConfigSchema } from "./sparkplug.ts";
import { MiravoTemplateSchema, MQTTProtocolConfigSchema } from "./template.ts";

function makeModel(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "2",
    model: { name: "test-model" },
    members: {
      rpm: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        unit: "rpm",
        generator: { type: "sine", center: 1500, amplitude: 10, period: 60 },
      },
    },
    ...overrides,
  };
}

describe("Shared schema hardening", () => {
  test.each([
    { groupId: "plant/line" },
    { edgeNodeId: "node+" },
    { primaryHostId: "host/#" },
    { primaryHostId: "界".repeat(21844) },
    { groupId: "\ud800" },
    { groupId: "x".repeat(32768), edgeNodeId: "y".repeat(32768) },
    { embedded: false },
    { embedded: false, external: "not-a-url" },
    { external: "mqtt://broker:1883" },
    { embedded: false, external: "https://broker" },
    { embedded: false, external: "mqtt://broker:1883", password: "secret" },
  ])("Sparkplug rejects invalid topic identity or broker configuration %#", (config) => {
    expect(SparkplugProtocolConfigSchema.safeParse(config).success).toBe(false);
  });

  test.each([
    {
      name: "infinite deadband",
      config: {
        embedded: true,
        port: 1883,
        retain: false,
        rbe: {
          enabled: true,
          deadband: Number.POSITIVE_INFINITY,
        },
      },
    },
    {
      name: "infinite reconnect delays",
      config: {
        embedded: false,
        external: "mqtt://127.0.0.1:1883",
        retain: false,
        reconnect: {
          maxAttempts: 5,
          initialDelayMs: Number.POSITIVE_INFINITY,
          maxDelayMs: 30_000,
        },
      },
    },
  ])("MQTT protocol config rejects $name", ({ config }) => {
    const parsed = MQTTProtocolConfigSchema.safeParse(config);
    expect(parsed.success).toBe(false);
  });

  test("MQTT protocol config defaults metadata to base, accepts full and rejects other modes", () => {
    const base = { embedded: true, port: 1883, retain: false };
    expect(MQTTProtocolConfigSchema.parse(base).metadata).toBe("base");
    expect(MQTTProtocolConfigSchema.parse({ ...base, metadata: "full" }).metadata).toBe("full");
    expect(MQTTProtocolConfigSchema.safeParse({ ...base, metadata: "verbose" }).success).toBe(
      false,
    );
  });

  test("MQTT protocol config defaults payload to envelope and accepts plain", () => {
    const base = { embedded: true, port: 1883, retain: false };
    expect(MQTTProtocolConfigSchema.parse(base).payload).toBe("envelope");
    expect(MQTTProtocolConfigSchema.parse({ ...base, payload: "plain" }).payload).toBe("plain");
    expect(MQTTProtocolConfigSchema.safeParse({ ...base, payload: "raw" }).success).toBe(false);
  });

  test("template rejects non-numeric asset parameter overrides", () => {
    const parsed = MiravoTemplateSchema.safeParse({
      kind: "MiravoTemplate",
      version: "1",
      name: "bad-template-overrides",
      areas: [
        {
          name: "area1",
          lines: [
            {
              name: "line1",
              assets: [
                {
                  model: "pump",
                  count: 1,
                  variation: 0,
                  parameters: {
                    rated_rpm: "fast",
                  },
                },
              ],
            },
          ],
        },
      ],
    });

    expect(parsed.success).toBe(false);
  });

  test("template accepts asset starting_hours overrides", () => {
    const parsed = MiravoTemplateSchema.safeParse({
      kind: "MiravoTemplate",
      version: "1",
      name: "aged-template",
      areas: [
        {
          name: "area1",
          lines: [
            {
              name: "line1",
              assets: [
                {
                  model: "pump",
                  count: 1,
                  variation: 0,
                  starting_hours: 6500,
                },
              ],
            },
          ],
        },
      ],
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.areas[0]?.lines[0]?.assets[0]?.starting_hours).toBe(6500);
    }
  });

  test.each(["mqtt", "opcua", "modbus"])("template rejects unknown %s config keys", (protocol) => {
    const parsed = MiravoTemplateSchema.safeParse({
      kind: "MiravoTemplate",
      version: "1",
      name: "protocol-typo",
      protocols: { [protocol]: { prot: 4841 } },
      areas: [{ name: "area1", lines: [{ name: "line1", assets: [{ model: "pump", count: 1 }] }] }],
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.code).toBe("unrecognized_keys");
      expect(parsed.error.issues[0]?.path).toEqual(["protocols", protocol]);
    }
  });

  test("model rejects unknown fault keys such as a fault-level duration_s", () => {
    const parsed = AssetModelSchema.safeParse(
      makeModel({
        faults: [
          {
            name: "jam",
            duration_s: 20,
            trigger: { rate_per_hour: 0 },
            effects: { rpm: { multiplier: 0 } },
          },
        ],
      }),
    );

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.code).toBe("unrecognized_keys");
      expect(parsed.error.issues[0]?.path).toEqual(["faults", 0]);
    }
  });

  test("adapter metrics reject non-finite publish latency", () => {
    const parsed = AdapterMetricsSchema.safeParse({
      connected: true,
      messagesPublished: 1,
      messagesAttempted: 1,
      messagesFiltered: 0,
      errorsCount: 0,
      lastPublishMs: Number.POSITIVE_INFINITY,
    });

    expect(parsed.success).toBe(false);
  });

  test("websocket schema accepts runtime ticks with live adapter metrics", () => {
    const parsed = WSMessageSchema.safeParse({
      type: "runtime:tick",
      revision: 4,
      tick: 12,
      simulationTime: 12.5,
      delta: [
        {
          assetId: "pump-001",
          memberName: "rpm",
          value: 1500,
          quality: "good",
        },
      ],
      assetCount: 1,
      lines: [
        {
          line: "machining",
          stations: [{ id: "cnc-001", state: "running", good: 3, scrap: 1 }],
          buffers: [{ after: "cnc-001", level: 2, capacity: 10 }],
        },
      ],
      timeMultiplier: 2,
      metrics: {
        core: {
          memberValueCount: 4,
          quarantinedAssetCount: 0,
          engineErrorsCount: 0,
          tickOverrunsCount: 0,
          circuitBreakerTripsCount: 0,
          uptimeMs: 1_250,
          actualTicksPerSecond: 9.8,
        },
        adapters: [
          {
            name: "mqtt",
            metrics: {
              connected: true,
              messagesPublished: 42,
              messagesAttempted: 45,
              messagesFiltered: 3,
              errorsCount: 0,
              lastPublishMs: 2.2,
            },
          },
        ],
      },
    });

    expect(parsed.success).toBe(true);
  });

  test("runtime snapshot asset details validate members and input bindings", () => {
    const details = RuntimeSnapshotSchema.shape.assetDetails;
    const member = {
      name: "header_pressure",
      value: 7.4,
      quality: "good",
      unit: "bar",
      kind: "variable",
      dataType: "Double",
    };
    const asset = {
      id: "press-001",
      name: "Press 1",
      display: { kind: "press", headline: ["header_pressure"] },
      members: [member],
      parameters: {},
      controls: { members: [], methods: [], faults: [] },
      inputs: [{ port: "supply_air_pressure", asset: "compressor-001", member: "header_pressure" }],
    };

    expect(details.safeParse([asset]).success).toBe(true);
    expect(
      details.safeParse([{ ...asset, members: [{ ...member, quality: "stale" }] }]).success,
    ).toBe(false);
    expect(details.safeParse([{ ...asset, inputs: [{ port: "p", asset: "a" }] }]).success).toBe(
      false,
    );
  });

  test("websocket schema rejects invalid runtime events", () => {
    const parsed = WSMessageSchema.safeParse({
      type: "runtime:event",
      revision: 2,
      event: {
        kind: "adapter:enabled",
        name: "mqtt",
      },
    });

    expect(parsed.success).toBe(false);
  });

  test("integration stream schema accepts terminal events", () => {
    const parsed = IntegrationStreamEventSchema.safeParse({
      event: "complete",
      data: {
        operationId: "op-123",
        applied: 2,
        failed: 1,
        duration: 1250,
        plan: {
          sourceMode: "managed",
          targetHost: "le.example.local",
          sourceHostname: "miravo.local",
          scope: ["devices", "models"],
          filters: {},
          entries: [
            {
              action: "create",
              resourceType: "device",
              name: "pump-001",
            },
          ],
        },
      },
    });

    expect(parsed.success).toBe(true);
  });

  test("integration stream schema accepts log events", () => {
    const parsed = IntegrationStreamEventSchema.safeParse({
      event: "log",
      data: {
        level: "info",
        message: "Using live engine port for mqtt: :51234 (template declared :1883)",
        protocol: "mqtt",
        port: 51234,
        templatePort: 1883,
      },
    });

    expect(parsed.success).toBe(true);
  });

  test("integration stream schema accepts accepted events", () => {
    const parsed = IntegrationStreamEventSchema.safeParse({
      event: "accepted",
      data: {
        operationId: "op-123",
        type: "apply",
        targetId: "env-1",
        template: "smart-factory",
      },
    });

    expect(parsed.success).toBe(true);
  });

  test("integration stream schema rejects malformed error events", () => {
    const parsed = IntegrationStreamEventSchema.safeParse({
      event: "error",
      data: {},
    });

    expect(parsed.success).toBe(false);
  });

  test("model accepts parameter references in dynamic generator coefficients", () => {
    const parsed = AssetModelSchema.safeParse(
      makeModel({
        parameters: {
          gain: { type: "float", default: 1.2 },
          bias: { type: "float", default: 2.5 },
          on: { type: "float", default: 70 },
          off: { type: "float", default: 40 },
        },
        members: {
          cmd: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "%",
            generator: { type: "step", values: [0, 100], interval: 10 },
          },
          lagged: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "%",
            generator: {
              type: "first-order-lag",
              tau: 5,
              gain: "$param.gain",
              bias: "$param.bias",
              input: { member: "cmd" },
            },
          },
          relay: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "pu",
            generator: {
              type: "hysteresis-relay",
              on_threshold: "$param.on",
              off_threshold: "$param.off",
              output_on: 1,
              output_off: 0,
              initial_state: "off",
              mode: "rising",
              input: { member: "lagged" },
            },
          },
        },
      }),
    );

    expect(parsed.success).toBe(true);
  });

  test.each([
    {
      name: "$param references to non-numeric parameters in coefficients",
      model: makeModel({
        parameters: { threshold_label: { type: "string", default: "high" } },
        members: {
          source: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "%",
            generator: { type: "step", values: [0, 100], interval: 60 },
          },
          relay: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "pu",
            generator: {
              type: "hysteresis-relay",
              on_threshold: "$param.threshold_label",
              off_threshold: 10,
              output_on: 1,
              output_off: 0,
              initial_state: "off",
              mode: "rising",
              input: { member: "source" },
            },
          },
        },
      }),
    },
    {
      name: "input.param references to non-numeric parameters",
      model: makeModel({
        parameters: { mode: { type: "string", default: "auto" } },
        members: {
          derived: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "%",
            generator: {
              type: "first-order-lag",
              tau: 10,
              input: { param: "mode" },
            },
          },
        },
      }),
    },
  ])("model rejects $name", ({ model }) => {
    const parsed = AssetModelSchema.safeParse(model);
    expect(parsed.success).toBe(false);
  });

  test("model rejects parameter default type mismatches", () => {
    const parsed = AssetModelSchema.safeParse(
      makeModel({
        parameters: {
          bad_float: { type: "float", default: "not-a-number" },
        },
      }),
    );

    expect(parsed.success).toBe(false);
  });

  test("model accepts literal $param-like strings in non-parameter fields", () => {
    const parsed = AssetModelSchema.safeParse(
      makeModel({
        members: {
          source: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            unit: "%",
            generator: { type: "step", values: [0, 100], interval: 60 },
          },
          relay_state: {
            kind: "variable",
            data_type: "String",
            access: "read",
            generator: {
              type: "hysteresis-relay",
              on_threshold: 80,
              off_threshold: 20,
              output_on: "$param.RUNNING",
              output_off: "$param.STOPPED",
              initial_state: "off",
              mode: "rising",
              input: { member: "source" },
            },
          },
        },
      }),
    );

    expect(parsed.success).toBe(true);
  });
});

describe("template input bindings", () => {
  const templateWith = (inputs: unknown) => ({
    kind: "MiravoTemplate",
    version: "1",
    name: "bound",
    areas: [
      {
        name: "area1",
        lines: [{ name: "line1", assets: [{ model: "reader", count: 3, inputs }] }],
      },
    ],
  });

  test("a binding names the source asset and member", () => {
    const parsed = MiravoTemplateSchema.safeParse(
      templateWith({ feed: { asset: "boiler-001", member: "supply_temperature" } }),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.areas[0]?.lines[0]?.assets[0]?.inputs).toEqual({
        feed: { asset: "boiler-001", member: "supply_temperature" },
      });
    }
  });

  test.each([
    ["a bare string", { feed: "boiler-001.supply_temperature" }],
    ["an unknown key", { feed: { asset: "a", member: "m", scale: 2 } }],
    ["a missing member", { feed: { asset: "a" } }],
    ["a bad port name", { "bad name": { asset: "a", member: "m" } }],
  ])("%s is rejected", (_name, inputs) => {
    expect(MiravoTemplateSchema.safeParse(templateWith(inputs)).success).toBe(false);
  });
});

describe("MQTT protocol config defaults", () => {
  test("retain defaults to true so late subscribers receive the last value of every tag", () => {
    const parsed = MQTTProtocolConfigSchema.parse({});
    expect(parsed.retain).toBe(true);
    expect(MQTTProtocolConfigSchema.parse({ retain: false }).retain).toBe(false);
  });
});
