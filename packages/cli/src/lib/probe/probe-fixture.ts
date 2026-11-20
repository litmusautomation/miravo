import { expect } from "bun:test";
import { createEngine } from "@miravo/core";
import { ModbusAdapter } from "@miravo/modbus";
import { MQTTAdapter } from "@miravo/mqtt";
import type { Manifest } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { withEnvVar } from "../../commands/cli-test-setup.ts";
import { runProbe } from "./run.ts";
import type { ProbeRequest } from "./types.ts";

// The real adapters own wire behavior. This fixture owns discovery-to-evidence
// sampling, which adapter fidelity tests cannot detect (cached samples, wrong
// endpoints, lost partials).
export async function factory(payload: "envelope" | "plain" = "envelope") {
  const engine = createEngine({
    factoryName: "probe-test",
    seed: 1,
    tickIntervalMs: 20,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "probe-pump" },
    members: {
      pressure: { kind: "variable", data_type: "Double", access: "readwrite", default: 3.25 },
      wave: {
        kind: "variable",
        data_type: "Double",
        access: "read",
        generator: { type: "sine", center: 10, amplitude: 1, period: 2 },
      },
      running: { kind: "variable", data_type: "Boolean", access: "read", default: true },
      count: { kind: "variable", data_type: "UInt16", access: "read", default: 7 },
      label: { kind: "property", data_type: "String", access: "read", default: "true" },
      unpublished: { kind: "property", data_type: "String", access: "read" },
    },
  });
  const [asset] = engine.runtime.spawn("probe-pump", 1, { unsBasePath: "probe/plant" });
  if (!asset) throw new Error("Expected probe fixture asset");
  const mqtt = new MQTTAdapter(engine.bus);
  const modbus = new ModbusAdapter(engine.bus, engine);
  await mqtt.start({
    name: "mqtt",
    enabled: true,
    embedded: true,
    host: "127.0.0.1",
    port: 0,
    retain: true,
    payload,
    rbe: { enabled: true },
  });
  await modbus.start({ name: "modbus", enabled: true, host: "127.0.0.1", port: 0 });
  engine.registerAvailableAdapter(
    "mqtt",
    async () => ({ adapter: mqtt, endpoint: mqtt.brokerUrl ?? "", boundPort: mqtt.port }),
    { embedded: true, host: "127.0.0.1", port: mqtt.port, payload },
  );
  engine.registerAvailableAdapter(
    "modbus",
    async () => ({
      adapter: modbus,
      endpoint: `modbus://127.0.0.1:${modbus.port}`,
      boundPort: modbus.port,
    }),
    { host: "127.0.0.1", port: modbus.port },
  );
  expect(await engine.enableAdapter("mqtt")).toMatchObject({ success: true });
  expect((await engine.enableAdapter("modbus")).success).toBe(true);
  await engine.start();
  await Bun.sleep(100);
  expect((await engine.execute({ type: "pause" })).success).toBe(true);
  let stateTransform = (state: ReturnType<typeof engine.getState>) => state;
  let manifestTransform = (manifest: Manifest) => manifest;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname === `${ADMIN_API_PREFIX}/readyz`)
        return Response.json({ processId: "probe-factory" });
      if (
        request.headers.get("authorization") !==
        `Basic ${Buffer.from("admin:probe-secret").toString("base64")}`
      )
        return new Response(null, { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === `${ADMIN_API_PREFIX}/state`)
        return Response.json(stateTransform(engine.getState()));
      if (path === `${ADMIN_API_PREFIX}/manifest`)
        return Response.json(manifestTransform(engine.getManifest()));
      return new Response(null, { status: 404 });
    },
  });
  return {
    engine,
    mqtt,
    modbus,
    asset: asset.id,
    adminUrl: `http://127.0.0.1:${server.port}`,
    port: server.port ?? 0,
    transformState(transform: typeof stateTransform) {
      stateTransform = transform;
    },
    transformManifest(transform: typeof manifestTransform) {
      manifestTransform = transform;
    },
    run(request: Omit<ProbeRequest, "asset" | "adminUrl">) {
      return withEnvVar("MIRAVO_ADMIN_PASSWORD", "probe-secret", () =>
        runProbe({
          asset: asset.id,
          adminUrl: `http://127.0.0.1:${server.port}`,
          timeoutMs: 400,
          intervalMs: 10,
          ...request,
        }),
      );
    },
    async close() {
      server.stop(true);
      await engine.stop();
    },
    async waitForSubscription() {
      const end = Date.now() + 800;
      while ((mqtt.getMetrics().clients?.subscriptions ?? 0) === 0 && Date.now() < end)
        await Bun.sleep(5);
      expect(mqtt.getMetrics().clients?.subscriptions).toBeGreaterThan(0);
    },
  };
}
