import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine } from "@miravo/core";
import { brokerEndpointOptions, EmbeddedBroker } from "@miravo/mqtt";
import { SparkplugAdapter } from "@miravo/sparkplug";
import { connectAsync } from "mqtt";
import {
  encodePayload,
  type SparkplugPayload,
} from "../../../../protocols/sparkplug/src/payload.ts";
import type { ProbeContext, ProbeSelection } from "./types.ts";

export async function until(predicate: () => boolean): Promise<void> {
  const end = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error("Expected Sparkplug wire event did not arrive");
    await Bun.sleep(5);
  }
}

export function selection(member: string, dataType = "Double"): ProbeSelection {
  const address = { topic: "spBv1.0/G/DDATA/N/pump-001", deviceId: "pump-001", metric: member };
  return {
    address,
    tag: {
      asset: "pump-001",
      member,
      dataType,
      model: "pump",
      browsePath: `pump-001/${member}`,
      access: "readwrite",
      kind: "variable",
      protocols: { sparkplug: address },
    },
  };
}

// A real local broker exposes subscription acknowledgements to coordinate the fixture,
// not a production switch. The adapter uses its ordinary external-broker transport.
export async function wireFixture() {
  const broker = new EmbeddedBroker();
  await broker.start(0);
  const endpoint = `mqtt://127.0.0.1:${broker.port}`;
  const publisher = await connectAsync({
    ...brokerEndpointOptions(endpoint),
    clientId: "fixture",
    reconnectPeriod: 0,
  });
  const publications: string[] = [];
  publisher.on("message", (topic) => publications.push(topic));
  await publisher.subscribeAsync("spBv1.0/#");
  let expectedSubscriptions = 0;
  const controllers: AbortController[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  return {
    broker,
    endpoint,
    publisher,
    publications,
    context(selections: ProbeSelection[], samples = 2, timeoutMs = 500): ProbeContext {
      expectedSubscriptions = broker.subscriptionCount + 6;
      const controller = new AbortController();
      controllers.push(controller);
      timers.push(setTimeout(() => controller.abort(), timeoutMs));
      return {
        protocol: "sparkplug",
        config: { embedded: true, groupId: "G", edgeNodeId: "N" },
        endpoint,
        host: "127.0.0.1",
        port: broker.port,
        selections,
        samples,
        intervalMs: 10,
        deadline: Date.now() + timeoutMs,
        signal: controller.signal,
      };
    },
    async subscribed() {
      await until(() => broker.subscriptionCount >= expectedSubscriptions);
    },
    async frame(type: string, payload: SparkplugPayload, device?: string, retained = false) {
      await publisher.publishAsync(
        `spBv1.0/G/${type}/N${device ? `/${device}` : ""}`,
        encodePayload(payload),
        { qos: 1, retain: retained },
      );
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      await publisher.endAsync(true);
      await broker.stop();
    },
  };
}

export async function adapterFixture() {
  const wire = await wireFixture();
  const stateDirectory = await mkdtemp(join(tmpdir(), "miravo-probe-sparkplug-"));
  const engine = createEngine({ factoryName: "probe-sparkplug", persistence: { enabled: false } });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    members: {
      pressure: { kind: "variable", data_type: "Double", access: "readwrite", default: 3.25 },
      signed: { kind: "variable", data_type: "Int32", access: "readwrite", default: -1 },
      constant: { kind: "variable", data_type: "Boolean", access: "read", default: true },
    },
  });
  engine.runtime.spawn("pump", 1);
  const adapter = new SparkplugAdapter({
    stateDirectory,
    getSnapshot: () => engine.graph.snapshot(),
    writeMember: (asset, member, value) => engine.runtime.writeMember(asset, member, value),
  });
  await adapter.start({
    name: "sparkplug",
    enabled: true,
    embedded: false,
    external: wire.endpoint,
    groupId: "G",
    edgeNodeId: "N",
    primaryHostId: "fixture-host",
  });
  let timestamp = 0;
  return {
    ...wire,
    engine,
    adapter,
    async online(online: boolean) {
      await wire.publisher.publishAsync(
        "spBv1.0/STATE/fixture-host",
        JSON.stringify({ online, timestamp: ++timestamp }),
        { qos: 1, retain: true },
      );
      await until(() => adapter.getMetrics().publishing === online);
    },
    async close() {
      await adapter.stop();
      await wire.close();
      await rm(stateDirectory, { recursive: true, force: true });
    },
  };
}
