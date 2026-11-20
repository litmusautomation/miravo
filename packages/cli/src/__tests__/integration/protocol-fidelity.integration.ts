/**
 * Third-party-client fidelity: real engine + real OPC UA / Modbus / MQTT adapters,
 * driven by an OPC UA client, raw Modbus TCP frames and an MQTT client.
 */
import "@miravo/opcua/hostname-compat";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createConnection } from "node:net";
import { createEngine, type Engine } from "@miravo/core";
import { ModbusAdapter } from "@miravo/modbus";
import { MQTTAdapter } from "@miravo/mqtt";
import { OPCUAAdapter } from "@miravo/opcua";
import { type AssetModel, MIRAVO_VERSION } from "@miravo/shared";
import { connect } from "mqtt";
import type { OPCUAClient as Client, ClientSession } from "node-opcua-client";

const {
  AttributeIds,
  BrowseDirection,
  DataType,
  MessageSecurityMode,
  OPCUAClient,
  ReferenceTypeIds,
  SecurityPolicy,
  StatusCodes,
  Variant,
} = await import("node-opcua-client");

const FACTORY = "fidelity";

const MODEL: AssetModel = {
  schema_version: "2",
  model: { name: "fidelity-pump", namespace: "com.miravo.testing.fidelity-pump" },
  methods: {
    Start: {
      runtime: { type: "set-members", writes: [{ member: "run_command", value: true }] },
      output_arguments: { accepted: { data_type: "Boolean" } },
    },
    SetSpeed: {
      input_arguments: { speed: { data_type: "Double" } },
      runtime: { type: "set-members", writes: [{ member: "speed_setpoint", argument: "speed" }] },
      output_arguments: { accepted: { data_type: "Boolean" } },
    },
  },
  members: {
    serial_number: { kind: "property", data_type: "String", access: "read", default: "SN-42" },
    run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: false },
    speed_setpoint: {
      kind: "variable",
      data_type: "Double",
      access: "readwrite",
      unit: "bar",
      eu_range: [0, 10],
      default: 5,
    },
    pressure: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      unit: "bar",
      default: 3,
    },
    cycle_count: {
      kind: "variable",
      data_type: "UInt16",
      access: "read",
      unit: "count",
      default: 7,
    },
  },
};

let engine: Engine;
let opcua: OPCUAAdapter;
let modbus: ModbusAdapter;
let mqtt: MQTTAdapter;
let client: Client;
let session: ClientSession;
let assetId: string;
let browsePath: string;

const nodeId = (suffix: string) => `ns=1;s=${browsePath}/${suffix}`;

beforeAll(async () => {
  engine = createEngine({
    factoryName: FACTORY,
    seed: 42,
    tickIntervalMs: 100,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel(MODEL);
  const [asset] = engine.runtime.spawn("fidelity-pump", 1, { unsBasePath: "acme/plant" });
  if (!asset) throw new Error("spawn failed");
  assetId = asset.id;
  browsePath = asset.browsePath.join("/");

  mqtt = new MQTTAdapter(engine.bus);
  await mqtt.start({
    name: "mqtt",
    enabled: true,
    embedded: true,
    host: "127.0.0.1",
    port: 0,
    retain: true,
    factoryName: FACTORY,
  });
  engine.registerAdapter(mqtt);

  opcua = new OPCUAAdapter(engine.bus, engine);
  await opcua.start({
    name: "opcua",
    enabled: true,
    host: "127.0.0.1",
    port: 0,
    security: "none",
    factoryName: FACTORY,
  });
  engine.registerAdapter(opcua);

  modbus = new ModbusAdapter(engine.bus, engine);
  await modbus.start({ name: "modbus", enabled: true, host: "127.0.0.1", port: 0 });
  engine.registerAdapter(modbus);

  await engine.start();
  await Bun.sleep(600);

  client = OPCUAClient.create({
    endpointMustExist: false,
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
  });
  await client.connect(opcua.endpointUrl ?? "");
  session = await client.createSession();
});

afterAll(async () => {
  await session?.close();
  await client?.disconnect();
  await engine?.stop("fidelity test teardown");
});

const member = (name: string) => engine.runtime.getAsset(assetId)?.members.get(name)?.value;

async function childNames(parent: string): Promise<Map<string, string>> {
  const result = await session.browse({
    nodeId: parent,
    browseDirection: BrowseDirection.Forward,
    referenceTypeId: ReferenceTypeIds.HasProperty,
    includeSubtypes: true,
    resultMask: 63,
  });
  return new Map(
    (result.references ?? []).map((ref) => [ref.browseName.name ?? "", ref.nodeId.toString()]),
  );
}

describe("OPC UA identity", () => {
  test("namespace, application URI and build info are Miravo's, not node-opcua defaults", async () => {
    const namespaces = (await session.read({ nodeId: "i=2255", attributeId: AttributeIds.Value }))
      .value.value as string[];
    expect(namespaces[1]).toBe("urn:miravo:server");

    const endpoints = await client.getEndpoints();
    expect(endpoints[0]?.server.applicationUri).toBe("urn:miravo:server");

    const buildInfo = (await session.read({ nodeId: "i=2260", attributeId: AttributeIds.Value }))
      .value.value;
    expect(buildInfo.productName).toBe("Miravo");
    expect(buildInfo.softwareVersion).toBe(MIRAVO_VERSION);
    expect(buildInfo.buildDate.getFullYear()).toBeGreaterThanOrEqual(new Date().getFullYear());
  });

  test("node ids stay in namespace index 1 with string identifiers", async () => {
    const value = await session.read({
      nodeId: nodeId("pressure"),
      attributeId: AttributeIds.Value,
    });
    expect(value.statusCode).toBe(StatusCodes.Good);
    expect(value.value.value).toBe(3);
  });
});

describe("OPC UA engineering units", () => {
  test("members with unit and eu_range expose EURange and EngineeringUnits", async () => {
    const props = await childNames(nodeId("speed_setpoint"));
    expect([...props.keys()].sort()).toEqual(["EURange", "EngineeringUnits"]);

    const range = (
      await session.read({ nodeId: props.get("EURange") ?? "", attributeId: AttributeIds.Value })
    ).value.value;
    expect([range.low, range.high]).toEqual([0, 10]);
    const units = (
      await session.read({
        nodeId: props.get("EngineeringUnits") ?? "",
        attributeId: AttributeIds.Value,
      })
    ).value.value;
    expect(units.displayName.text).toBe("bar");
  });

  test("unit-only numeric members expose EngineeringUnits", async () => {
    const props = await childNames(nodeId("cycle_count"));
    expect([...props.keys()]).toEqual(["EngineeringUnits"]);
  });
});

describe("OPC UA client writes", () => {
  test("an accepted write reaches the engine", async () => {
    const status = await session.write({
      nodeId: nodeId("speed_setpoint"),
      attributeId: AttributeIds.Value,
      value: { value: new Variant({ dataType: DataType.Double, value: 7.5 }) },
    });
    expect(status).toBe(StatusCodes.Good);
    expect(member("speed_setpoint")).toBe(7.5);
  });

  test("out-of-range, non-finite and wrong-type writes are rejected and change nothing", async () => {
    const write = (variant: InstanceType<typeof Variant>) =>
      session.write({
        nodeId: nodeId("speed_setpoint"),
        attributeId: AttributeIds.Value,
        value: { value: variant },
      });

    expect(await write(new Variant({ dataType: DataType.Double, value: 1000 }))).toBe(
      StatusCodes.BadOutOfRange,
    );
    expect(await write(new Variant({ dataType: DataType.Double, value: Number.NaN }))).toBe(
      StatusCodes.BadTypeMismatch,
    );
    expect(await write(new Variant({ dataType: DataType.String, value: "fast" }))).toBe(
      StatusCodes.BadTypeMismatch,
    );
    expect(member("speed_setpoint")).toBe(7.5);
  });

  test("read-only variables stay BadNotWritable", async () => {
    const status = await session.write({
      nodeId: nodeId("pressure"),
      attributeId: AttributeIds.Value,
      value: { value: new Variant({ dataType: DataType.Double, value: 1 }) },
    });
    expect(status).toBe(StatusCodes.BadNotWritable);
  });
});

describe("OPC UA methods", () => {
  test("methods declare their OutputArguments", async () => {
    const props = await childNames(nodeId("Start"));
    expect(props.has("OutputArguments")).toBe(true);
  });

  test("SetSpeed outside eu_range is rejected and leaves the setpoint alone", async () => {
    const before = member("speed_setpoint");
    const result = await session.call({
      objectId: `ns=1;s=${browsePath}`,
      methodId: nodeId("SetSpeed"),
      inputArguments: [new Variant({ dataType: DataType.Double, value: 1000 })],
    });
    expect(result.statusCode).not.toBe(StatusCodes.Good);
    expect(member("speed_setpoint")).toBe(before);
  });
});

describe("engine command path", () => {
  test("SetSpeed outside eu_range returns an actionable error", async () => {
    const result = await engine.execute({
      type: "invokeMethod",
      assetId,
      method: "SetSpeed",
      arguments: { speed: 1000 },
    });
    expect(result.success).toBe(false);
    expect(result.message).toContain("outside eu_range [0, 10]");
    expect(result.error).toBe("Write a value between 0 and 10.");
  });
});

async function modbusRequest(fc: number, data: Buffer, unitId = 1): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ port: modbus.port ?? 0, host: "127.0.0.1" });
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error(`Modbus FC 0x${fc.toString(16)} got no response.`));
    });
    socket.on("error", reject);
    socket.on("connect", () => {
      const header = Buffer.alloc(8);
      header.writeUInt16BE(data.length + 2, 4);
      header.writeUInt8(unitId, 6);
      header.writeUInt8(fc, 7);
      socket.write(Buffer.concat([header, data]));
    });
    let response = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length < 6 || response.length < 6 + response.readUInt16BE(4)) return;
      socket.destroy();
      resolve(response);
    });
  });
}

function modbusAddress(memberName: string): number {
  const registers = modbus.introspect()["registers"] as ReadonlyArray<{
    address: number;
    member: string;
  }>;
  const entry = registers.find((r) => r.member === memberName);
  if (!entry) throw new Error(`No Modbus register for ${memberName}.`);
  return entry.address;
}

const exceptionOf = (response: Buffer): number | undefined =>
  (response.readUInt8(7) & 0x80) !== 0 ? response.readUInt8(8) : undefined;

describe("Modbus against the real engine", () => {
  test("FC16 float write inside eu_range reaches the engine; outside is exception 03", async () => {
    const address = modbusAddress("speed_setpoint");
    const floatWrite = (value: number) => {
      const request = Buffer.alloc(9);
      request.writeUInt16BE(address, 0);
      request.writeUInt16BE(2, 2);
      request.writeUInt8(4, 4);
      request.writeFloatBE(value, 5);
      return modbusRequest(0x10, request);
    };

    expect(exceptionOf(await floatWrite(2.5))).toBeUndefined();
    expect(member("speed_setpoint")).toBe(2.5);

    expect(exceptionOf(await floatWrite(1000))).toBe(0x03);
    expect(exceptionOf(await floatWrite(Number.NaN))).toBe(0x03);
    expect(member("speed_setpoint")).toBe(2.5);
  });

  test("read-only and unmapped addresses are exception 02, unsupported functions 01", async () => {
    const readOnly = Buffer.alloc(4);
    readOnly.writeUInt16BE(modbusAddress("cycle_count"), 0);
    readOnly.writeUInt16BE(1, 2);
    expect(exceptionOf(await modbusRequest(0x06, readOnly))).toBe(0x02);

    const unmapped = Buffer.alloc(4);
    unmapped.writeUInt16BE(60000, 0);
    unmapped.writeUInt16BE(1, 2);
    expect(exceptionOf(await modbusRequest(0x03, unmapped))).toBe(0x02);
    expect(exceptionOf(await modbusRequest(0x01, unmapped))).toBe(0x01);
  });
});

describe("MQTT late subscribers", () => {
  test("a client subscribing to # after startup receives static members", async () => {
    const received = new Map<string, boolean>();
    const mqttClient = connect(mqtt.brokerUrl ?? "", { reconnectPeriod: 0 });
    try {
      await new Promise<void>((resolve, reject) => {
        mqttClient.once("connect", () => resolve());
        mqttClient.once("error", reject);
      });
      mqttClient.on("message", (topic, _payload, packet) => {
        received.set(topic, packet.retain);
      });
      await new Promise<void>((resolve, reject) => {
        mqttClient.subscribe("#", (error) => (error ? reject(error) : resolve()));
      });
      await Bun.sleep(500);
    } finally {
      mqttClient.end(true);
    }

    const serial = [...received.keys()].find((topic) => topic.endsWith("/serial_number"));
    expect(serial).toBeDefined();
    expect(received.get(serial ?? "")).toBe(true);
    expect([...received.keys()].some((topic) => topic.endsWith("/cycle_count"))).toBe(true);
  });
});

describe("rejected client writes", () => {
  test("a burst of out-of-range writes is counted per adapter and is not an engine error", async () => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const onError = (e: { error: Error }) => errors.push(e.error.message);
    const onWarn = (e: { message: string }) => warnings.push(e.message);
    engine.bus.on("engine:error", onError);
    engine.bus.on("engine:warn", onWarn);
    const opcuaBefore = opcua.getMetrics().rejectedWrites ?? 0;
    const modbusBefore = modbus.getMetrics().rejectedWrites ?? 0;
    const request = Buffer.alloc(9);
    request.writeUInt16BE(modbusAddress("speed_setpoint"), 0);
    request.writeUInt16BE(2, 2);
    request.writeUInt8(4, 4);
    request.writeFloatBE(1000, 5);

    try {
      for (let i = 0; i < 40; i++) {
        const status = await session.write({
          nodeId: nodeId("speed_setpoint"),
          attributeId: AttributeIds.Value,
          value: { value: new Variant({ dataType: DataType.Double, value: 1000 }) },
        });
        expect(status).toBe(StatusCodes.BadOutOfRange);
        expect(exceptionOf(await modbusRequest(0x10, request))).toBe(0x03);
      }
    } finally {
      engine.bus.off("engine:error", onError);
      engine.bus.off("engine:warn", onWarn);
    }

    expect(errors).toEqual([]);
    expect((opcua.getMetrics().rejectedWrites ?? 0) - opcuaBefore).toBe(40);
    expect((modbus.getMetrics().rejectedWrites ?? 0) - modbusBefore).toBe(40);
    expect(opcua.getMetrics().errorsCount).toBe(0);
    expect(modbus.getMetrics().errorsCount).toBe(0);
    expect(warnings.filter((w) => w.includes("rejected write to")).length).toBeLessThanOrEqual(2);
  });
});
