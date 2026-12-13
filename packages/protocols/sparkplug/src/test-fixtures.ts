import { createServer } from "node:net";
import {
  AssetGraph,
  AssetRuntime,
  createEventBus,
  createSeededRNG,
  FaultEngine,
  LifecycleEngine,
} from "@miravo/core";
import { Aedes, type Client } from "aedes";
import { connectAsync, type MqttClient } from "mqtt";
import protobuf from "protobufjs";
import type { SparkplugAdapter } from "./adapter.ts";
import { SPARKPLUG_PROTO } from "./proto.ts";

const wireType = protobuf
  .parse(SPARKPLUG_PROTO)
  .root.lookupType("org.eclipse.tahu.protobuf.Payload");
interface Metric {
  name: string;
  datatype?: number;
  timestamp?: number;
  intValue?: number;
  longValue?: number;
  doubleValue?: number;
  booleanValue?: boolean;
  stringValue?: string;
  properties?: { keys: string[]; values: { type: number; intValue: number }[] };
}
interface Frame {
  topic: string;
  qos: number;
  retain: boolean;
  timestamp?: number;
  seq?: number;
  metrics: Metric[];
}

export async function until(predicate: () => boolean, timeout = 4000): Promise<void> {
  const end = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= end) throw new Error("Expected Sparkplug broker event did not arrive.");
    await Bun.sleep(5);
  }
}

export function runtimeStack() {
  const bus = createEventBus();
  const graph = new AssetGraph();
  const runtime = new AssetRuntime(
    bus,
    graph,
    createSeededRNG(4),
    new LifecycleEngine(),
    new FaultEngine(),
  );
  runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    members: {
      setpoint: {
        kind: "variable",
        data_type: "Double",
        access: "readwrite",
        default: 5,
        eu_range: [0, 10],
      },
      count: { kind: "variable", data_type: "UInt16", access: "readwrite", default: 0 },
      signed: { kind: "variable", data_type: "Int32", access: "readwrite", default: -1 },
      readback: { kind: "variable", data_type: "Double", access: "read", default: 1 },
      label: { kind: "variable", data_type: "String", access: "readwrite", default: "" },
    },
  });
  runtime.spawn("pump", 1);
  return { bus, graph, runtime };
}

export async function externalBroker() {
  const broker = await Aedes.createBroker();
  const server = createServer(broker.handle);
  const clients = new Map<string, Client>();
  const connects: { clean: boolean; willQos: number; willRetain: boolean; bdSeq: number }[] = [];
  broker.on("client", (client) => {
    clients.set(client.id, client);
  });
  broker.on("clientDisconnect", (client) => {
    clients.delete(client.id);
  });
  broker.preConnect = (_client, packet, done) => {
    if (packet.will) {
      const will = wireType.toObject(
        wireType.decode(
          typeof packet.will.payload === "string"
            ? Buffer.from(packet.will.payload)
            : packet.will.payload,
        ),
        { longs: Number },
      ) as {
        metrics: Metric[];
      };
      connects.push({
        clean: packet.clean ?? false,
        willQos: packet.will.qos ?? 0,
        willRetain: packet.will.retain ?? false,
        bdSeq: will.metrics[0]?.longValue ?? -1,
      });
    }
    done(null, true);
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing broker address");
  return {
    broker,
    clients,
    connects,
    url: `mqtt://127.0.0.1:${address.port}`,
    close: async () => {
      for (const client of clients.values()) client.conn.destroy();
      await new Promise<void>((resolve) => broker.close(resolve));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function observe(url: string) {
  const client = await connectAsync(url, { reconnectPeriod: 0 });
  const frames: Frame[] = [];
  client.on("message", (topic, bytes, packet) => {
    if (topic.startsWith("spBv1.0/STATE/")) return;
    const payload = wireType.toObject(wireType.decode(bytes), { longs: Number }) as Omit<
      Frame,
      "topic" | "qos" | "retain"
    >;
    frames.push({
      ...payload,
      metrics: payload.metrics ?? [],
      topic,
      qos: packet.qos,
      retain: packet.retain,
    });
  });
  await client.subscribeAsync("spBv1.0/#", { qos: 1 });
  return { client, frames };
}

export async function state(client: MqttClient, online: boolean, timestamp: number) {
  await client.publishAsync("spBv1.0/STATE/host", JSON.stringify({ online, timestamp }), {
    qos: 1,
    retain: true,
  });
}
export async function command(client: MqttClient, topic: string, metrics: object[]) {
  await client.publishAsync(
    topic,
    Buffer.from(wireType.encode(wireType.create({ timestamp: Date.now(), metrics })).finish()),
    { qos: 0 },
  );
}

export function pauseDeviceSocket(
  stack: ReturnType<typeof runtimeStack>,
  broker: Awaited<ReturnType<typeof externalBroker>>,
) {
  const edge = [...broker.clients.values()].find((client) => client.id.startsWith("miravo-sp-"));
  if (!edge) throw new Error("Missing Edge Node socket");
  if (
    !("pause" in edge) ||
    typeof edge.pause !== "function" ||
    !("resume" in edge) ||
    typeof edge.resume !== "function"
  ) {
    throw new Error("Aedes client must support pausing and resuming its packet reader.");
  }
  // Aedes uses readable-mode reads, which socket.pause() does not suspend.
  edge.pause();
  for (const id of stack.graph.getNodes().keys()) {
    // Larger than the loopback socket buffers of a host that sizes them well above 64 KiB.
    stack.runtime.writeMember(id, "label", "a".repeat(1_048_576));
    stack.runtime.writeMember(id, "count", 1);
  }
  const resume = edge.resume;
  return {
    resume: () => {
      resume.call(edge);
    },
  };
}

export async function backpressuredTick(
  adapter: SparkplugAdapter,
  stack: ReturnType<typeof runtimeStack>,
  broker: Awaited<ReturnType<typeof externalBroker>>,
) {
  const edge = pauseDeviceSocket(stack, broker);
  const published = adapter.getMetrics().messagesPublished;
  const tick = adapter.onTick(stack.graph.snapshot());
  await Bun.sleep(100);
  if (adapter.getMetrics().messagesPublished - published >= stack.graph.size) {
    edge.resume();
    await tick;
    throw new Error("Fixture did not create real socket backpressure.");
  }
  return { edge, tick };
}
