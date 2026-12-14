import { expect, test } from "bun:test";
import { mkdtemp, mkdtempDisposable, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const demo = resolve(import.meta.dir, "../../../../../examples/miravo-litmus-edge-dfd");
const script = join(demo, "scripts/appliance-template.ts");
const source = await Bun.file(join(demo, "le-setup/le-template.json")).text();
const host = "192.0.2.15";
const externalHistory = { LE_TSDB_URL: "http://history.example.invalid:8086" };
const {
  renderApplianceTemplate,
}: {
  renderApplianceTemplate(source: string, env: Record<string, string>): string;
} = await import(script);

interface Attribute {
  id: string;
  parentId: string;
  name: string;
  topicExpression: string;
  unit: string;
}

interface Template {
  analytics2: { Variables: { DBValue?: string; Value?: string }[] };
  stats: { devices: { id: string }[] };
  dtwin: {
    models: { id: string; dynamicAttributes: Attribute[] }[];
    instances: {
      name: string;
      modelId: string;
      parameters: { name: string; value: string }[];
      dynamicAttributes: Attribute[];
    }[];
  };
  devicehub: {
    Devs: {
      Registers: {
        id: string;
        deviceId: string;
        tag_name: string;
        settings?: Record<string, string>;
        meta: string | object;
      }[];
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

function checkPreview(preview: Template, routed: Template) {
  const history = preview.cc.instances.splice(2);
  expect(history).toHaveLength(14);
  for (const { config } of history) {
    expect(typeof config === "string" ? JSON.parse(config) : config).toMatchObject({
      hostname: host,
      password: "***",
    });
  }
  expect(preview).toEqual(routed);
}

test("external TSDB preview includes all masked routes and never overwrites", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-export-"));
  try {
    const output = join(dir, "appliance.json");
    const render = () =>
      Bun.$`bun ${script} --output ${output}`
        .env({ PATH: Bun.env["PATH"], DETROIT_HOST: host, ...externalHistory })
        .quiet();
    const result = await render();
    expect(result.stderr.toString()).toContain("LE_TSDB_URL");
    expect(result.stderr.toString()).not.toContain(externalHistory.LE_TSDB_URL);
    if (process.platform !== "win32") expect((await stat(output)).mode & 0o777).toBe(0o600);
    checkPreview(await Bun.file(output).json(), expected([14840, 1502, 1102, 11883, 15432]));
    await Bun.write(output, "keep");
    expect((await render().nothrow()).exitCode).not.toBe(0);
    expect(await Bun.file(output).text()).toBe("keep");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const id = crypto.randomUUID();
const password = `test-"\\${crypto.randomUUID()}`;

async function uploadFixture(
  runtime: string = id,
  secret = password,
  options: Record<string, string> = externalHistory,
) {
  const dir = await mkdtempDisposable(join(tmpdir(), "detroit-upload-"));
  const output = join(dir.path, "import.json");
  const env = {
    DETROIT_HOST: host,
    DETROIT_MIRAVO_ID: runtime,
    POSTGRES_PASSWORD: secret,
    ...options,
  };
  const render = () =>
    Bun.$`bun ${script} --upload-output ${output}`
      .env({ PATH: Bun.env["PATH"], ...env })
      .quiet()
      .nothrow();
  return { env, output, render, [Symbol.asyncDispose]: () => dir.remove() };
}

test.each([
  ["missing runtime ID", "", password, "DETROIT_MIRAVO_ID"],
  ["invalid runtime ID", "invalid", password, "Invalid Detroit runtime identity"],
  ["empty password", id, "", "POSTGRES_PASSWORD"],
  ["masked password", id, "***", "POSTGRES_PASSWORD"],
  ["padded demo password", id, " Miravo@Demo1 ", "POSTGRES_PASSWORD"],
] as const)("external TSDB upload rejects %s", async (_, runtime, secret, reason) => {
  await using fixture = await uploadFixture(runtime, secret);
  const result = await fixture.render();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(reason);
  expect(result.text() + result.stderr.toString()).not.toContain(password);
  expect(await Bun.file(fixture.output).exists()).toBe(false);
});

test("external TSDB upload preserves both event writers and all fourteen native history routes", async () => {
  await using fixture = await uploadFixture();
  const { output, render } = fixture;
  const result = await render();
  expect(result.exitCode).toBe(0);
  expect(result.text() + result.stderr.toString()).toBe("");
  if (process.platform !== "win32") expect((await stat(output)).mode & 0o777).toBe(0o600);
  const upload = await Bun.file(output).json();
  const routed = expected([14840, 1502, 1102, 11883, 15432]);
  const shipped = "b61f2973-e31d-4ee3-bdbd-eddef372177b";
  const bound: Template = JSON.parse(JSON.stringify(routed).replaceAll(shipped, id));
  for (const connector of bound.cc.instances) {
    const config =
      typeof connector.config === "string" ? JSON.parse(connector.config) : connector.config;
    expect(config).toMatchObject({ username: "acme", database: "acme", password: "***" });
    connector.config = JSON.stringify({ ...config, password });
  }
  const { devicehub, dtwin, analytics2, stats, cc } = bound;
  for (const twin of [...dtwin.models, ...dtwin.instances]) {
    for (const attr of twin.dynamicAttributes) {
      attr.unit = attr.unit === "%" ? "pct" : attr.unit.split("/").join("Per");
    }
  }
  await using native = await uploadFixture(id, password, {});
  expect((await native.render()).exitCode).toBe(0);
  const reference = await Bun.file(native.output).json();
  expect(reference.cc.instances).toHaveLength(16);
  expect(cc.instances).toHaveLength(2);
  cc.instances.push(...reference.cc.instances.slice(2));
  expect(upload).toEqual({ devicehub, dtwin, analytics2, stats, cc });
  expect(upload).toEqual(reference);
  expect((await render()).exitCode).not.toBe(0);
});

interface Connector {
  id: string;
  config: string;
  topics: { id: string; localName: string; remoteName: string }[];
}

test("the native upload adds project-scoped history routes without exposing credentials in the preview", async () => {
  const password = crypto.randomUUID();
  await using fixture = await uploadFixture(id, password, {
    ...externalHistory,
    DETROIT_POSTGRES_PORT: "25432",
  });
  const { env } = fixture;
  const preview = renderApplianceTemplate(source, env);
  expect(preview).toBe(renderApplianceTemplate(source, { ...env, LE_TSDB_URL: "" }));
  expect(preview).not.toContain(password);
  const expected: Connector[] = JSON.parse(preview).cc.instances;
  const other: Connector[] = JSON.parse(
    renderApplianceTemplate(source, { ...env, DETROIT_MIRAVO_ID: crypto.randomUUID() }),
  ).cc.instances;
  expect((await fixture.render()).exitCode).toBe(0);
  const upload = await Bun.file(fixture.output).json();
  for (const connector of expected) {
    const config = JSON.parse(connector.config);
    expect(config).toMatchObject({
      username: "acme",
      database: "acme",
      hostname: host,
      port: 25432,
      password: "***",
      createTable: false,
    });
    connector.config = JSON.stringify({ ...config, password });
  }
  expect(upload.cc.instances).toEqual(expected);
  const ids = (connectors: Connector[]) =>
    new Set(connectors.flatMap((c) => [c.id, ...c.topics.map((t) => t.id)]));
  expect(ids(expected).size).toBe(32);
  const others = ids(other);
  for (const id of ids(expected.slice(2))) expect(others.has(id)).toBe(false);
});

test("native history covers only dashboard publishers and keeps the sensor axes separate", () => {
  const rendered = renderApplianceTemplate(source, { DETROIT_HOST: host });
  const instances: Connector[] = JSON.parse(rendered).cc.instances;
  const routes = new Map<string, Record<string, string>>();
  for (const connector of instances.slice(2)) {
    const config = JSON.parse(connector.config);
    const [topic] = connector.topics;
    if (!topic) throw new Error("Missing dashboard subscription");
    expect(topic).toMatchObject({ enabled: true, isLocalToRemote: true, remoteName: config.table });
    expect(config.mapping.observed_ms).toBe("{{.timestamp}}");
    routes.set(topic.localName, config.mapping);
  }
  expect(routes.size).toBe(14);
  for (const [device, tags] of Object.entries({
    cnc_op10: ["bearing_temp", "vibration_x", "vibration_y", "vibration_z"],
    compressor_001: ["header_pressure", "discharge_flow", "motor_current"],
    chiller_001: ["supply_temp", "supply_target"],
  })) {
    for (const tag of tags) {
      const alias = `devicehub.alias.acme_detroit_${device}.${tag}`;
      expect(routes.get(alias)?.["value"]).toBe("{{.value}}");
      expect(instances.find((c) => c.topics[0]?.localName === alias)?.topics[0]?.remoteName).toBe(
        `history_${tag}`,
      );
    }
  }
  for (const [name, field] of Object.entries({
    "line1.oee": "line_oee",
    energy: "kw_plant",
    health: "worst_asset",
    predictive: "cnc_op20_tool_hours_to_change",
    anomaly: "moving_average",
  })) {
    expect(routes.get(`acme.detroit.kpi.${name}`)?.[field]).toBe(`{{.${field}}}`);
  }
  const missing = source.replace("acme.detroit.kpi.anomaly", "acme.detroit.kpi.renamed");
  expect(() => renderApplianceTemplate(missing, { DETROIT_HOST: host })).toThrow(
    "Missing Detroit publisher",
  );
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

test("appliance routes discard masked OPC UA session material in either settings encoding", () => {
  const template: Template = JSON.parse(source);
  const device = template.devicehub.Devs.find((d) => d.Dev.name === "acme_detroit_cnc_op10")?.Dev;
  if (!device) throw new Error("Missing Detroit OP10");
  const settings = {
    ...(typeof device.settings === "string" ? JSON.parse(device.settings) : device.settings),
    SessionCertificate: "***",
    SessionPrivateKey: "***",
  };
  for (const value of [settings, JSON.stringify(settings)]) {
    device.settings = value;
    const preview = renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host });
    expect(preview).not.toMatch(/Session(Certificate|PrivateKey)/);
  }
});

test("published ports override every route without changing mixed Edge encodings or bindings", () => {
  const rendered = renderApplianceTemplate(JSON.stringify(mixEncodings(JSON.parse(source))), {
    DETROIT_HOST: host,
    ...externalHistory,
    DETROIT_OPCUA_PORT: "24840",
    DETROIT_MODBUS_PORT: "2502",
    DETROIT_S7_PORT: "2102",
    DETROIT_MQTT_PORT: "21883",
    DETROIT_POSTGRES_PORT: "25432",
    POSTGRES_PASSWORD: "not-for-export",
  });
  checkPreview(JSON.parse(rendered), mixEncodings(expected([24840, 2502, 2102, 21883, 25432])));
});

test.each([
  ["wildcard bindings", "0.0.0.0", "15432", "DETROIT_HOST"],
  ["unassigned bindings", host, "15432", "assigned"],
  ["conflicting ports", host, "1502", "DETROIT_POSTGRES_PORT"],
] as const)("preflight refuses %s before Compose", async (_, address, port, key) => {
  const result = await Bun.$`bun ${script} --preflight`
    .env({ PATH: Bun.env["PATH"], DETROIT_HOST: address, DETROIT_POSTGRES_PORT: port })
    .quiet()
    .nothrow();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(key);
});

test.each([
  ["compressor_001", "header_pressure", "address", "14"],
  ["press_op40", "state", "address", "1928"],
  ["press_op40", "oil_temperature", "DB", "1"],
] as const)("rejects stale %s.%s %s before import", (device, tag, key, value) => {
  const template: Template = JSON.parse(source);
  const register = template.devicehub.Devs.find(
    (d) => d.Dev.name === `acme_detroit_${device}`,
  )?.Registers.find((r) => r.tag_name === tag);
  if (!register?.settings) throw new Error(`Missing ${tag}`);
  register.settings[key] = value;
  expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
    /register plan/,
  );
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

test("rejects a Modbus string subscription with no register source", () => {
  const template: Template = JSON.parse(source);
  const twin = template.dtwin.instances.find((t) => t.name === "acme_detroit_compressor_001");
  if (!twin) throw new Error("Missing Detroit compressor");
  const model = template.dtwin.models.find((m) => m.id === twin.modelId);
  if (!model) throw new Error("Missing Detroit compressor model");
  const attribute = {
    id: crypto.randomUUID(),
    parentId: "00000000-0000-0000-0000-000000000000",
    name: "health_state",
    unit: "",
    topicExpression: "devicehub.alias.{device}.health_state",
  };
  const reject = () =>
    expect(() => renderApplianceTemplate(JSON.stringify(template), { DETROIT_HOST: host })).toThrow(
      /sanitized/,
    );
  model.dynamicAttributes.push(attribute);
  reject();
  twin.dynamicAttributes.push({ ...attribute, id: crypto.randomUUID(), parentId: attribute.id });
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
