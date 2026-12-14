import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../../packages/cli/src/commands/start/template-loader.ts";
import { ContentCatalog, createEngine } from "../../../packages/core/src/index.ts";
import { ModbusAdapter } from "../../../packages/protocols/modbus/src/adapter.ts";
import { MQTTAdapter } from "../../../packages/protocols/mqtt/src/adapter.ts";
import { EmbeddedBroker } from "../../../packages/protocols/mqtt/src/embedded.ts";
import { OPCUAAdapter } from "../../../packages/protocols/opcua/src/adapter.ts";
import { S7Adapter } from "../../../packages/protocols/s7/src/adapter.ts";
import source from "../le-setup/le-template.json";
import { verifyPlantProgress } from "../le-setup/observations.ts";
import { observeWire } from "../le-setup/wire.ts";
import { wireRoutes } from "../le-setup/wire-routes.ts";
import { commissioningRoutes, templatePath } from "./verify-wire.ts";

const host = "127.0.0.1";

test("commissioning requires an explicit simulation host and matches the offline planner to the published ports", async () => {
  await expect(commissioningRoutes({})).rejects.toThrow("DETROIT_HOST");
  expect(() => wireRoutes(source, { DETROIT_HOST: "0.0.0.0" })).toThrow("DETROIT_HOST");
  expect(() => wireRoutes(source, { DETROIT_HOST: host, DETROIT_OPCUA_PORT: "1502" })).toThrow(
    "distinct port",
  );
  const env = { DETROIT_HOST: host, DETROIT_MQTT_PORT: "2883" };
  const routes = await commissioningRoutes(env);
  expect(routes).toEqual(wireRoutes(source, env));
  const stale = structuredClone(source);
  const pressure = stale.devicehub.Devs.flatMap((d) => d.Registers).find(
    (r) => r.meta.asset === "compressor-001" && r.tag_name === "header_pressure",
  );
  if (!pressure?.settings) throw new Error("Missing compressor pressure");
  pressure.settings.address = "14";
  await expect(commissioningRoutes(env, new Blob([JSON.stringify(stale)]))).rejects.toThrow(
    "register plan",
  );
  expect(routes.map((route) => `${route.protocol}://${route.host}:${route.port}`)).toEqual([
    "opcua://127.0.0.1:14840",
    "modbus://127.0.0.1:1502",
    "s7://127.0.0.1:1102",
    "mqtt://127.0.0.1:2883",
  ]);
  const pump = wireRoutes(source).find((r) => r.protocol === "mqtt");
  expect(pump?.host).toBe("mqtt.det.acme.internal");
  expect(pump?.points[0]?.address).toBe(
    "AcmePrecision/Detroit/Utilities/Process-Cooling/pump-coolant/elapsed_s",
  );
});

test("healthy traffic on a different MQTT topic, a retained replay and unchanged values cannot activate devices", async () => {
  const broker = new EmbeddedBroker();
  await broker.start(0, host);
  const pump = wireRoutes(source, {
    DETROIT_HOST: host,
    DETROIT_MQTT_PORT: String(broker.port),
  }).filter((r) => r.protocol === "mqtt");
  const topic = pump[0].points[0].address;
  const publish = (name: string, value: number, retain = false) =>
    broker.publish({
      cmd: "publish",
      topic: name,
      payload: Buffer.from(String(value)),
      qos: 0,
      dup: false,
      retain,
    });
  let value = 0;
  let fixed = false;
  const timer = setInterval(() => {
    void publish(`${topic}/other`, ++value);
    if (fixed) void publish(topic, 2);
  }, 40);
  try {
    await publish(topic, 1, true);
    await expect(observeWire(pump, 900)).rejects.toThrow("no fresh samples");
    expect(value).toBeGreaterThan(2);
    expect(broker.clientCount).toBe(0);
    fixed = true;
    await expect(observeWire(pump, 900)).rejects.toThrow("stale samples");
    expect(broker.subscriptionCount).toBe(0);
  } finally {
    clearInterval(timer);
    await broker.stop();
  }
}, 8000);

test("real Detroit adapters deliver changing wire samples through the operator routes", async () => {
  const home = await mkdtemp(join(tmpdir(), "detroit-sim-"));
  const engine = createEngine({
    factoryName: "detroit-wire",
    seed: 7,
    tickIntervalMs: 250,
    persistence: { enabled: false },
  });
  const broker = new EmbeddedBroker();
  const opcua = new OPCUAAdapter(engine.bus, engine);
  const modbus = new ModbusAdapter(engine.bus, engine);
  const s7 = new S7Adapter(engine.bus, engine, { stateDirectory: home });
  const mqtt = new MQTTAdapter(engine.bus);
  try {
    const catalog = new ContentCatalog({ cwd: home, miravoHome: home });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    const loaded = await engine.execute({ type: "loadTemplate", templatePath });
    if (!loaded.success) throw new Error(loaded.message);
    await broker.start(0, host);
    for (const adapter of [opcua, modbus, s7, mqtt]) {
      const config = {
        name: adapter.name,
        enabled: true,
        host,
        port: 0,
        security: "none",
        mappingId: "detroit-test",
        factoryName: "detroit-wire",
        embedded: false,
        external: `mqtt://${host}:${broker.port}`,
        payload: "plain",
      };
      engine.registerAvailableAdapter(
        adapter.name,
        async () => {
          await adapter.start(config);
          return {
            adapter,
            boundPort: adapter.port,
            endpoint: `${adapter.name}://${host}:${adapter.port ?? broker.port}`,
          };
        },
        config,
      );
      const enabled = await engine.enableAdapter(adapter.name);
      if (!enabled.success) throw new Error(enabled.message);
    }
    await engine.start();
    const routes = await commissioningRoutes({
      DETROIT_HOST: host,
      DETROIT_OPCUA_PORT: String(opcua.port),
      DETROIT_MODBUS_PORT: String(modbus.port),
      DETROIT_S7_PORT: String(s7.port),
      DETROIT_MQTT_PORT: String(broker.port),
    });
    const snapshot = () => ({
      state: engine.getState(),
      metrics: engine.getMetrics(),
      assetDetails: engine.getAssetDetails(),
    });
    const deadline = Date.now() + 3000;
    while (engine.getMetrics().core.tickCount < 2 && Date.now() < deadline) await Bun.sleep(25);
    const before = snapshot();
    const observations = await observeWire(routes);
    verifyPlantProgress(before, snapshot());
    expect(observations.map((o) => o.protocol)).toEqual(["opcua", "modbus", "s7", "mqtt"]);
    for (const sample of observations) {
      expect(sample.after.value).not.toBe(sample.before.value);
      expect(Date.parse(sample.after.observedAt)).toBeGreaterThan(
        Date.parse(sample.before.observedAt),
      );
      expect(sample.unit).not.toBe("unknown");
    }
    expect(observations[0].after.quality).toBe("Good");
    expect(observations[2].after.quality).toBe("OK");
    expect(observations[3].source).toBe("acme-detroit-pump-coolant");
  } finally {
    await engine.stop();
    await broker.stop();
    await rm(home, { recursive: true, force: true });
  }
}, 25000);
