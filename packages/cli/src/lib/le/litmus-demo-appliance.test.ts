import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd");
const script = join(demo, "scripts/appliance-template.ts");
const source = await Bun.file(join(demo, "le-setup/le-template.json")).text();
const host = "192.0.2.15";
const {
  renderApplianceTemplate,
}: {
  renderApplianceTemplate(source: string, env: Record<string, string>): string;
} = await import(script);

interface Template {
  analytics2: { Variables: { DBValue?: string; Value?: string }[] };
  stats: { devices: { id: string }[] };
  dtwin: {
    instances: {
      name: string;
      parameters: { name: string; value: string }[];
      dynamicAttributes: { name: string; topicExpression: string }[];
    }[];
  };
  devicehub: {
    Devs: {
      Registers: { id: string; deviceId: string; tag_name: string; meta: string | object }[];
      Dev: {
        id: string;
        name: string;
        settings: Record<string, string> | string;
        driverId: string;
        meta_tags: string | object;
        stopped: boolean;
      };
    }[];
  };
  cc: { instances: { config: string | Record<string, unknown>; providerId: string }[] };
}

function expected(ports: number[]): Template {
  const [opcua, modbus, s7, mqtt, postgres] = ports;
  const template: Template = JSON.parse(source);
  for (const { Dev } of template.devicehub.Devs) {
    const settings = typeof Dev.settings === "string" ? JSON.parse(Dev.settings) : Dev.settings;
    if (settings["ServerURL"]) settings["ServerURL"] = `opc.tcp://${host}:${opcua}`;
    else if (settings["Address"])
      Object.assign(settings, { Address: host, BrokerAddress: host, Port: String(mqtt) });
    else
      Object.assign(settings, {
        networkAddress: host,
        networkPort: String(settings["networkPort"] === "502" ? modbus : s7),
      });
    if (typeof Dev.settings === "string") Dev.settings = JSON.stringify(settings);
  }
  for (const connector of template.cc.instances) {
    const config =
      typeof connector.config === "string" ? JSON.parse(connector.config) : connector.config;
    Object.assign(config, { hostname: host, port: postgres });
    if (typeof connector.config === "string") connector.config = JSON.stringify(config);
  }
  return template;
}

test("explicit output changes only the eleven routes and two masked connectors and never overwrites", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-export-"));
  try {
    const output = join(dir, "appliance.json");
    const render = () =>
      Bun.$`bun ${script} --output ${output}`
        .env({ PATH: Bun.env["PATH"], DETROIT_HOST: host })
        .quiet();
    await render();
    if (process.platform !== "win32") expect((await stat(output)).mode & 0o777).toBe(0o600);
    expect(await Bun.file(output).json()).toEqual(expected([14840, 1502, 1102, 11883, 15432]));
    await Bun.write(output, "keep");
    expect((await render().nothrow()).exitCode).not.toBe(0);
    expect(await Bun.file(output).text()).toBe("keep");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function mixEncodings(template: Template) {
  const device = template.devicehub.Devs[0]?.Dev;
  const connector = template.cc.instances[0];
  if (!device || !connector) throw new Error("Missing Detroit device or connector");
  for (const key of ["meta_tags", "settings"] as const) {
    const value = device[key];
    device[key] = typeof value === "string" ? JSON.parse(value) : JSON.stringify(value);
  }
  const register = template.devicehub.Devs[0]?.Registers[0];
  if (!register) throw new Error("Missing Detroit register");
  register.meta =
    typeof register.meta === "string" ? JSON.parse(register.meta) : JSON.stringify(register.meta);
  connector.config =
    typeof connector.config === "string"
      ? JSON.parse(connector.config)
      : JSON.stringify(connector.config);
  return template;
}

test("published ports override every route without changing mixed Edge encodings or bindings", () => {
  const rendered = renderApplianceTemplate(JSON.stringify(mixEncodings(JSON.parse(source))), {
    DETROIT_HOST: host,
    DETROIT_OPCUA_PORT: "24840",
    DETROIT_MODBUS_PORT: "2502",
    DETROIT_S7_PORT: "2102",
    DETROIT_MQTT_PORT: "21883",
    DETROIT_POSTGRES_PORT: "25432",
    POSTGRES_PASSWORD: "not-for-export",
  });
  expect(JSON.parse(rendered)).toEqual(mixEncodings(expected([24840, 2502, 2102, 21883, 25432])));
});

test("rejects missing or unsuitable Compose bindings and malformed or conflicting ports", () => {
  expect(() => renderApplianceTemplate(source, {})).toThrow("DETROIT_HOST");
  for (const address of [
    "0.0.0.0",
    "127.0.0.1",
    "224.1.1.1",
    "192.0.2.256",
    "user@host:443",
    "192.0.2.1/path",
  ]) {
    expect(() => renderApplianceTemplate(source, { DETROIT_HOST: address })).toThrow(
      "DETROIT_HOST",
    );
  }
  for (const port of ["", "0", "-2", "65536", "1883x", "1e4", "1502"]) {
    expect(() =>
      renderApplianceTemplate(source, { DETROIT_HOST: host, DETROIT_POSTGRES_PORT: port }),
    ).toThrow("DETROIT_POSTGRES_PORT");
  }
});

test("a twin cannot subscribe to a renamed tag even when a sibling still publishes it", () => {
  const template: Template = JSON.parse(source);
  const twin = template.dtwin.instances.find((t) => t.name === "acme_detroit_cnc_op10");
  const parameter = twin?.parameters.find((p) => p.name === "device");
  const binding = twin?.dynamicAttributes.find((a) => a.name === "spindle_speed_feedback");
  const device = template.devicehub.Devs.find((d) => d.Dev.name === parameter?.value);
  const register = device?.Registers.find((r) => r.tag_name === binding?.name);
  if (!twin || !register || !binding || !parameter)
    throw new Error("Missing OP10 spindle subscription");
  const reject = () =>
    expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
      /sanitized/,
    );
  register.tag_name += "_typo";
  reject();
  register.tag_name = binding.name;
  parameter.value = "acme_detroit_cnc_op20";
  reject();
  parameter.value = twin.name;
  binding.topicExpression += "_typo";
  reject();
});

test("rejects dangling, missing, duplicated or cross-device register bindings", () => {
  const template: Template = JSON.parse(source);
  const first = template.devicehub.Devs[0];
  const last = template.devicehub.Devs.at(-1);
  const register = last?.Registers.at(-1);
  const other = first?.Registers[0];
  if (!first || !last || !register || !other) throw new Error("Missing Detroit register");
  const reject = () =>
    expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
      /sanitized/,
    );
  const original = { ...register };
  for (const change of [
    { deviceId: first.Dev.id },
    { deviceId: "" },
    { id: other.id },
    { id: "" },
    { meta: other.meta },
  ]) {
    Object.assign(register, change);
    reject();
    Object.assign(register, original);
  }
  const registers = last.Registers;
  last.Registers = [...registers, { ...register, id: crypto.randomUUID() }];
  reject();
  last.Registers = [];
  reject();
  last.Registers = registers;
  const owner = first.Dev.id;
  first.Dev.id = crypto.randomUUID();
  reject();
  first.Dev.id = owner;
  template.stats.devices.pop();
  reject();
});

test.each(["DBValue", "Value"] as const)(
  "rejects a populated analytics %s anywhere in the export",
  (key) => {
    const template: Template = JSON.parse(source);
    const variable = template.analytics2.Variables.at(-1);
    if (!variable) throw new Error("Missing Detroit analytics variable");
    variable[key] = JSON.stringify({ window: [1, 2] });
    expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
      /sanitized/,
    );
  },
);

test("refuses incompatible, incomplete or unsanitized exports instead of partially routing them", () => {
  const template: Template = JSON.parse(source);
  const { Devs } = template.devicehub;
  const { instances } = template.cc;
  const first = Devs[0];
  const connector = instances[0];
  if (!first || !connector) throw new Error("Missing Detroit device or connector");
  const reject = () =>
    expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
      /sanitized/,
    );
  template.devicehub.Devs = Devs.slice(1);
  reject();
  template.devicehub.Devs = [...Devs, first];
  reject();
  template.devicehub.Devs = Devs;
  const original = first.Dev;
  const settings =
    typeof original.settings === "string" ? JSON.parse(original.settings) : original.settings;
  for (const change of [
    { driverId: "unsupported" },
    { meta_tags: "{}" },
    { stopped: false },
    { settings: { ...settings, SessionPrivateKey: "not-for-export" } },
    {
      settings: {
        ...settings,
        ServerURL: "opc.tcp://wrong:4840",
        networkAddress: "wrong",
        BrokerAddress: "wrong",
      },
    },
  ]) {
    first.Dev = { ...original, ...change };
    reject();
  }
  first.Dev = original;
  template.cc.instances = instances.slice(1);
  reject();
  template.cc.instances = instances;
  const config =
    typeof connector.config === "string" ? JSON.parse(connector.config) : connector.config;
  for (const change of [
    { providerId: "unsupported" },
    { config: JSON.stringify({ ...config, password: "not-for-export" }) },
  ]) {
    instances[0] = { ...connector, ...change };
    reject();
  }
});
