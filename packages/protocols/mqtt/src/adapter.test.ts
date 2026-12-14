import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { EventEmitter } from "node:events";
import { createServer } from "node:net";
import type {
  AssetGraphDelta,
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  MemberDefinition,
  MemberValue,
  MethodDefinition,
  ProtocolConfig,
  UNSValue,
} from "@miravo/shared";
import { ProtocolAdapterError } from "@miravo/shared";
import type { MqttClient } from "mqtt";
import { connect } from "mqtt";
import type { MQTTAdapterBus } from "./adapter.ts";
import { MQTTAdapter } from "./adapter.ts";
import { EmbeddedBroker } from "./embedded.ts";
import { stopClient, waitForClientConnect } from "./test-helpers.ts";

interface TestSnapshotEntry {
  readonly topic: string;
  readonly value: number | string | boolean;
  readonly timestamp?: number;
  readonly quality?: "good" | "bad" | "uncertain";
  readonly metadata?: UNSValue["metadata"];
}

interface TestErrorEvent {
  readonly error: Error;
  readonly context: string;
}

interface ReceivedMessage {
  readonly topic: string;
  readonly payload: Record<string, unknown>;
  readonly retain: boolean;
}

interface TestWarnEvent {
  readonly message: string;
  readonly context: string;
}

interface ErrorBus {
  readonly events: TestErrorEvent[];
  readonly warnings: TestWarnEvent[];
  emit(type: "engine:error", event: TestErrorEvent): void;
  emit(type: "engine:warn", event: TestWarnEvent): void;
}

async function canBindLocalTcp(): Promise<boolean> {
  const probe = createServer();
  return new Promise((resolve) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {
        // ignore close races in probe cleanup
      }
    };

    (probe as unknown as EventEmitter).once("error", () => {
      cleanup();
      resolve(false);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      cleanup();
      resolve(true);
    });
    probe.listen(0);
  });
}

async function reservePort(): Promise<number> {
  const probe = createServer();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {
        // ignore close races in probe cleanup
      }
    };

    (probe as unknown as EventEmitter).once("error", (error: Error) => {
      cleanup();
      reject(error);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        cleanup();
        reject(new Error("Failed to resolve reserved port."));
        return;
      }
      const { port } = address;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
    probe.listen(0);
  });
}

const TCP_AVAILABLE = await canBindLocalTcp();
const describeIfTcp = TCP_AVAILABLE ? describe : describe.skip;

/** Collects emitted adapter errors and warnings for assertions. */
function createErrorBus(): ErrorBus {
  const events: TestErrorEvent[] = [];
  const warnings: TestWarnEvent[] = [];
  return {
    events,
    warnings,
    emit: (type: string, event: TestErrorEvent | TestWarnEvent) => {
      if (type === "engine:warn") {
        warnings.push(event as TestWarnEvent);
      } else {
        events.push(event as TestErrorEvent);
      }
    },
  } as ErrorBus;
}

/** Asserts adapter has exactly 0 publishes, 1 error, and bus contains the expected context. */
function expectSingleError(adapter: MQTTAdapter, bus: ErrorBus, context: string): void {
  const metrics = adapter.getMetrics();
  expect(metrics.messagesPublished).toBe(0);
  expect(metrics.errorsCount).toBe(1);
  expect(bus.events.some((event) => event.context === context)).toBe(true);
}

/** Creates a mock writable stream with sensible defaults for adapter tests. */
function createMockStream(writableLength: number | (() => number) = 0) {
  return {
    get writableLength() {
      return typeof writableLength === "function" ? writableLength() : writableLength;
    },
    writableHighWaterMark: 16_384,
    setMaxListeners: (_n: number) => {},
    getMaxListeners: () => 100_000,
  };
}

/** Returns a valid baseline protocol config with test-friendly defaults. */
function createTestConfig(
  overrides: Partial<ProtocolConfig> & {
    readonly embedded?: boolean;
    readonly external?: string;
    readonly host?: string;
    readonly port?: number;
    readonly retain?: boolean | undefined;
    readonly factoryName?: string;
    readonly payload?: "envelope" | "plain";
    readonly reconnect?: {
      readonly maxAttempts?: number;
      readonly initialDelayMs?: number;
      readonly maxDelayMs?: number;
    };
  } = {},
): ProtocolConfig {
  return {
    name: "mqtt",
    enabled: true,
    embedded: true,
    port: 0,
    retain: true,
    ...overrides,
  };
}

/**
 * Builds an AssetGraphSnapshot from concise topic/value fixtures.
 * Each topic is split into browse path segments (all but the last) and a member
 * name (the last segment). Entries sharing the same browse path are grouped
 * under the same asset node.
 */
function createTestSnapshot(entries: readonly TestSnapshotEntry[]): AssetGraphSnapshot {
  interface SnapshotNode {
    readonly browsePath: string[];
    readonly members: Map<string, Readonly<MemberValue>>;
    readonly memberDefs: Map<string, MemberDefinition>;
    readonly methodDefs: Map<string, MethodDefinition>;
    readonly id: string;
    readonly assetType: string;
  }

  const nodes = new Map<string, SnapshotNode>();

  for (const entry of entries) {
    const parts = entry.topic.split("/");
    const lastPart = parts[parts.length - 1];
    const memberName = parts.length > 1 && lastPart !== undefined ? lastPart : entry.topic;
    const browsePath = parts.length > 1 ? parts.slice(0, -1) : [];
    const nodeKey = browsePath.join("/");

    let node: SnapshotNode | undefined = nodes.get(nodeKey);
    if (!node) {
      const nextNode: SnapshotNode = {
        browsePath,
        members: new Map(),
        memberDefs: new Map(),
        methodDefs: new Map<string, MethodDefinition>(),
        id: entry.metadata?.assetId ?? (nodeKey || "root"),
        assetType: entry.metadata?.model ?? "test-asset",
      };
      nodes.set(nodeKey, nextNode);
      node = nextNode;
    }

    node.members.set(memberName, {
      value: entry.value,
      timestamp: entry.timestamp ?? 1,
      quality: entry.quality ?? "good",
    });

    // Populate memberDefs when unit metadata is provided
    if (entry.metadata?.unit !== undefined) {
      node.memberDefs.set(memberName, {
        kind: "variable",
        dataType: "Double",
        access: "read",
        unit: entry.metadata.unit,
        euRange: undefined,
      });
    }
  }

  const assets = new Map<string, AssetNodeSnapshot>();
  for (const [, node] of nodes) {
    const snapshot: AssetNodeSnapshot = {
      id: node.id,
      assetType: node.assetType,
      modelNamespace: undefined,
      displayName: node.id,
      browsePath: node.browsePath,
      memberDefs: node.memberDefs,
      methodDefs: node.methodDefs,
      members: node.members,
      parameters: {},
      operatingHours: 0,
      lifecycleStage: "running",
      activeFaults: new Set(),
    };
    assets.set(node.id, snapshot);
  }

  return { assets };
}

/** Subscribes to a topic filter and resolves when broker ack is received. */
function subscribe(client: MqttClient, topic: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.subscribe(topic, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

/** Polls until the condition holds or the timeout elapses. */
async function waitUntil(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Condition not met in time.");
    await Bun.sleep(10);
  }
}

/** Small delay helper used by polling loops in integration tests. */
function waitQuietly(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

/**
 * Subscribes, executes a publish trigger, and collects received messages.
 * Uses a polling wait so tests remain robust across slight runtime jitter.
 */
async function collectMessages(options: {
  readonly url: string;
  readonly filter: string;
  readonly trigger: () => Promise<void>;
  readonly count: number;
  readonly clients: Set<MqttClient>;
  readonly timeoutMs?: number;
}): Promise<readonly ReceivedMessage[]> {
  const client = connect(options.url, {
    reconnectPeriod: 0,
    connectTimeout: 1500,
  });
  options.clients.add(client);
  await waitForClientConnect(client);
  await subscribe(client, options.filter);

  const messages: ReceivedMessage[] = [];
  client.on("message", (topic, payload, packet) => {
    messages.push({
      topic,
      payload: JSON.parse(payload.toString("utf8")) as Record<string, unknown>,
      retain: Boolean(packet.retain),
    });
  });

  await options.trigger();

  if (options.count === 0) {
    await waitQuietly(options.timeoutMs ?? 150);
    return messages;
  }

  const timeoutMs = options.timeoutMs ?? 2500;
  const startedAt = Date.now();
  while (messages.length < options.count) {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(
        `Timed out waiting for ${options.count} MQTT messages (received ${messages.length}).`,
      );
    }
    await waitQuietly(20);
  }

  return messages;
}

/** Module-level shared broker — started once, reused across all non-reconnect tests. */
let sharedBroker: EmbeddedBroker;
let sharedBrokerUrl: string;

beforeAll(async () => {
  if (!TCP_AVAILABLE) return;
  sharedBroker = new EmbeddedBroker();
  await sharedBroker.start(0);
  sharedBrokerUrl = `mqtt://127.0.0.1:${sharedBroker.port}`;
});

afterAll(async () => {
  if (!TCP_AVAILABLE) return;
  await sharedBroker.stop();
});

/**
 * Connect a plain MQTTAdapter to the shared broker.
 * Returns the adapter and the broker URL so tests can subscribe via collectMessages.
 */
async function startExternalAdapterWithBroker(
  sets: { adapters: Set<MQTTAdapter> },
  configOverrides?: {
    readonly retain?: boolean | undefined;
    readonly factoryName?: string;
    readonly payload?: "envelope" | "plain";
  },
  deps?: Partial<{
    now: () => number;
    nowEpochMs: () => number;
    getStream: (client: MqttClient) => {
      writableLength: number;
      writableHighWaterMark: number;
      setMaxListeners?: (n: number) => unknown;
      getMaxListeners?: () => number;
    } | null;
  }>,
  bus?: ErrorBus,
): Promise<{ adapter: MQTTAdapter; brokerUrl: string }> {
  const adapter = new MQTTAdapter(bus, deps);
  sets.adapters.add(adapter);
  await adapter.start(
    createTestConfig({
      embedded: false,
      external: sharedBrokerUrl,
      ...(configOverrides ?? {}),
    }),
  );
  return { adapter, brokerUrl: sharedBrokerUrl };
}

async function cleanupAdaptersAndClients(
  adapters: Set<MQTTAdapter>,
  clients: Set<MqttClient>,
): Promise<void> {
  for (const client of clients) {
    await stopClient(client);
  }
  clients.clear();

  for (const adapter of adapters) {
    await adapter.stop();
  }
  adapters.clear();
}

describeIfTcp("MQTTAdapter", () => {
  const adapters = new Set<MQTTAdapter>();
  const clients = new Set<MqttClient>();

  afterEach(() => cleanupAdaptersAndClients(adapters, clients));

  test("start called twice rejects with ProtocolAdapterError", async () => {
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    await adapter.start(createTestConfig());

    await expect(adapter.start(createTestConfig())).rejects.toThrow(ProtocolAdapterError);
  });

  test("binds embedded broker to a custom host", async () => {
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    const port = await reservePort();
    await adapter.start(
      createTestConfig({
        embedded: true,
        host: "0.0.0.0",
        port,
      }),
    );

    const client = connect(`mqtt://127.0.0.1:${port}`);
    clients.add(client);
    await waitForClientConnect(client);

    expect(adapter.getMetrics().connected).toBe(true);
  });

  test("uses unique factory-scoped client IDs", async () => {
    const firstAdapter = new MQTTAdapter();
    adapters.add(firstAdapter);
    await firstAdapter.start(
      createTestConfig({
        embedded: false,
        external: sharedBrokerUrl,
        factoryName: "north-plant",
      }),
    );

    const firstClient = firstAdapter.getClient() as unknown as {
      options?: { clientId?: string };
    };
    const firstClientId = firstClient.options?.clientId ?? "";
    expect(firstClientId.startsWith("miravo-north-plant-")).toBe(true);

    await firstAdapter.stop();
    adapters.delete(firstAdapter);

    const secondAdapter = new MQTTAdapter();
    adapters.add(secondAdapter);
    await secondAdapter.start(
      createTestConfig({
        embedded: false,
        external: sharedBrokerUrl,
        factoryName: "north-plant",
      }),
    );

    const secondClient = secondAdapter.getClient() as unknown as {
      options?: { clientId?: string };
    };
    const secondClientId = secondClient.options?.clientId ?? "";
    expect(secondClientId.startsWith("miravo-north-plant-")).toBe(true);
    expect(secondClientId).not.toBe(firstClientId);
  });

  test("publishes snapshot entries to matching UNS topics", async () => {
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker({ adapters });

    const snapshot = createTestSnapshot([
      {
        topic: "site/area-a/line-1/pump-001/rpm",
        value: 1742,
        timestamp: 42,
        quality: "good",
      },
      {
        topic: "site/area-a/line-1/pump-001/status",
        value: "running",
        timestamp: 42,
        quality: "good",
      },
    ]);

    const received = await collectMessages({
      url: brokerUrl,
      filter: "site/#",
      clients,
      count: 2,
      trigger: async () => {
        await adapter.onTick(snapshot);
      },
    });

    const topics = received.map((entry) => entry.topic).sort();
    expect(topics).toEqual([
      "site/area-a/line-1/pump-001/rpm",
      "site/area-a/line-1/pump-001/status",
    ]);
  });

  test("embedded mode publishes directly through the in-process broker", async () => {
    const port = await reservePort();
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: true, port, retain: false }));

    expect(adapter.getClient()).toBeNull();

    const received = await collectMessages({
      url: `mqtt://127.0.0.1:${port}`,
      filter: "embedded/#",
      clients,
      count: 2,
      trigger: async () => {
        await adapter.onTick(
          createTestSnapshot([
            { topic: "embedded/pump-001/rpm", value: 1750 },
            { topic: "embedded/pump-001/status", value: "running" },
          ]),
        );
      },
    });

    expect(received.map((entry) => entry.topic).sort()).toEqual([
      "embedded/pump-001/rpm",
      "embedded/pump-001/status",
    ]);
    expect(adapter.getMetrics().messagesPublished).toBe(2);
  });

  test("embedded mode counts connected clients and their subscriptions", async () => {
    const port = await reservePort();
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: true, port }));
    expect(adapter.getMetrics().clients).toEqual({ active: 0, subscriptions: 0 });

    const url = `mqtt://127.0.0.1:${port}`;
    const a = connect(url, { reconnectPeriod: 0 });
    const b = connect(url, { reconnectPeriod: 0 });
    clients.add(a);
    clients.add(b);
    await Promise.all([waitForClientConnect(a), waitForClientConnect(b)]);
    await subscribe(a, "site/#");
    await subscribe(a, "other/+");
    await subscribe(b, "site/#");
    expect(adapter.getMetrics().clients).toEqual({ active: 2, subscriptions: 3 });

    await new Promise<void>((resolve) => a.unsubscribe("other/+", () => resolve()));
    expect(adapter.getMetrics().clients).toEqual({ active: 2, subscriptions: 2 });

    await stopClient(a);
    await waitUntil(() => adapter.getMetrics().clients?.active === 1);
    expect(adapter.getMetrics().clients).toEqual({ active: 1, subscriptions: 1 });
    await stopClient(b);
    await waitUntil(() => adapter.getMetrics().clients?.active === 0);
    expect(adapter.getMetrics().clients).toEqual({ active: 0, subscriptions: 0 });
  });

  test("control transport publishes in external mode", async () => {
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker({ adapters });
    const transport = adapter.getControlTransport();
    expect(transport).not.toBeNull();
    if (!transport) {
      throw new Error("Expected control transport");
    }

    transport.publish("$miravo/test-sim/metrics", '{"tick":1}', true);
    await waitQuietly(20);

    const published = await collectMessages({
      url: brokerUrl,
      filter: "$miravo/test-sim/metrics",
      clients,
      count: 1,
      trigger: async () => {},
      timeoutMs: 300,
    });

    expect(published[0]?.topic).toBe("$miravo/test-sim/metrics");
    expect(published[0]?.retain).toBe(true);
  });

  test("control transport publishes in embedded mode", async () => {
    const port = await reservePort();
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: true, port, retain: false }));

    const transport = adapter.getControlTransport();
    expect(transport).not.toBeNull();
    if (!transport) {
      throw new Error("Expected control transport");
    }

    const brokerUrl = `mqtt://127.0.0.1:${port}`;
    transport.publish("$miravo/test-sim/state", '{"state":"running"}', true);
    await waitQuietly(20);

    const published = await collectMessages({
      url: brokerUrl,
      filter: "$miravo/test-sim/state",
      clients,
      count: 1,
      trigger: async () => {},
      timeoutMs: 300,
    });

    expect(published[0]?.topic).toBe("$miravo/test-sim/state");
    expect(published[0]?.retain).toBe(true);
  });

  test("payload format is flat and maps simulation timestamp to wall-clock epoch ms", async () => {
    const engineStartedAtMs = 1_700_000_000_000;
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker({ adapters }, undefined, {
      nowEpochMs: () => engineStartedAtMs,
    });

    const received = await collectMessages({
      url: brokerUrl,
      filter: "factory/#",
      clients,
      count: 1,
      trigger: async () => {
        await adapter.onTick(
          createTestSnapshot([
            {
              topic: "factory/line-1/pump-001/pressure",
              value: 12.5,
              timestamp: 99,
              quality: "uncertain",
              metadata: {
                unit: "bar",
                assetId: "pump-001",
                model: "pump",
              },
            },
          ]),
        );
      },
    });

    expect(received[0]?.payload).toEqual({
      value: 12.5,
      timestamp: engineStartedAtMs + 99_000,
      quality: "uncertain",
      unit: "bar",
      assetId: "pump-001",
      model: "pump",
      dataType: "Double",
    });
  });

  test("plain payload publishes the bare value text and keeps the topic layout", async () => {
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker(
      { adapters },
      { payload: "plain" },
    );
    const raw = new Map<string, { text: string; retain: boolean }>();
    const client = connect(brokerUrl, { reconnectPeriod: 0, connectTimeout: 1500 });
    clients.add(client);
    await waitForClientConnect(client);
    await subscribe(client, "plain/#");
    client.on("message", (topic, payload, packet) => {
      raw.set(topic, { text: payload.toString("utf8"), retain: Boolean(packet.retain) });
    });

    await adapter.onTick(
      createTestSnapshot([
        {
          topic: "plain/pump-001/pressure",
          value: 42.5,
          timestamp: 5,
          quality: "good",
          metadata: { unit: "bar", assetId: "pump-001", model: "pump" },
        },
        { topic: "plain/pump-001/running", value: true, timestamp: 5, quality: "good" },
        { topic: "plain/pump-001/off", value: false, timestamp: 5, quality: "good" },
        { topic: "plain/pump-001/state", value: "running", timestamp: 5, quality: "good" },
        { topic: "plain/pump-001/count", value: 7, timestamp: 5, quality: "bad" },
      ]),
    );
    const startedAt = Date.now();
    while (raw.size < 5 && Date.now() - startedAt < 2500) await waitQuietly(20);

    expect(raw.get("plain/pump-001/pressure")).toEqual({ text: "42.5", retain: false });
    expect(raw.get("plain/pump-001/running")?.text).toBe("true");
    expect(raw.get("plain/pump-001/off")?.text).toBe("false");
    expect(raw.get("plain/pump-001/state")?.text).toBe("running");
    expect(raw.get("plain/pump-001/count")?.text).toBe("7");
  });

  test("retain true delivers values to late subscribers", async () => {
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker({ adapters });

    await adapter.onTick(
      createTestSnapshot([
        { topic: "line-1/pump-001/rpm", value: 1400, timestamp: 1, quality: "good" },
      ]),
    );

    const received = await collectMessages({
      url: brokerUrl,
      filter: "line-1/#",
      clients,
      count: 1,
      trigger: async () => {},
      timeoutMs: 300,
    });

    expect(received.length).toBe(1);
    expect(received[0]?.retain).toBe(true);
  });

  test("omitted retain config retains a once-published static member for late subscribers", async () => {
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker(
      { adapters },
      {
        retain: undefined,
      },
    );

    await adapter.onTick(
      createTestSnapshot([
        { topic: "static-late/line-1/pump-001/serial", value: 7, timestamp: 1, quality: "good" },
      ]),
    );
    // Later ticks carry no change for this member, so it is never published again.
    await adapter.onTick(
      createTestSnapshot([
        { topic: "static-late/line-1/pump-001/serial", value: 7, timestamp: 2, quality: "good" },
      ]),
    );

    const received = await collectMessages({
      url: brokerUrl,
      filter: "static-late/#",
      clients,
      count: 1,
      trigger: async () => {},
      timeoutMs: 500,
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.retain).toBe(true);
    expect(received[0]?.payload["value"]).toBe(7);
  });

  test("invalid config combinations fail with actionable ProtocolAdapterError", async () => {
    const bus = createErrorBus();

    // Case 1: external URL provided but embedded still true (default)
    const adapter1 = new MQTTAdapter(bus);
    adapters.add(adapter1);
    await expect(
      adapter1.start(createTestConfig({ external: "mqtt://127.0.0.1:1883" })),
    ).rejects.toThrow(ProtocolAdapterError);
    expect(bus.events.some((event) => event.context === "mqtt:start")).toBe(true);

    // Case 2: embedded false without external URL
    const adapter2 = new MQTTAdapter();
    adapters.add(adapter2);
    await expect(adapter2.start(createTestConfig({ embedded: false }))).rejects.toThrow(
      ProtocolAdapterError,
    );
  });

  test("publish failure increments errorsCount and emits mqtt:publish", async () => {
    const bus = createErrorBus();
    const { adapter } = await startExternalAdapterWithBroker(
      { adapters },
      undefined,
      undefined,
      bus,
    );

    await adapter.onTick(
      createTestSnapshot([{ topic: "a".repeat(70_000), value: 1, timestamp: 1, quality: "good" }]),
    );

    expectSingleError(adapter, bus, "mqtt:publish");
  });

  test("backpressure skips tick, emits mqtt:backpressure, and does not increment publish count", async () => {
    const bus = createErrorBus();
    const { adapter } = await startExternalAdapterWithBroker(
      { adapters },
      undefined,
      {
        getStream: () => ({
          writableLength: 1024,
          writableHighWaterMark: 1,
        }),
      },
      bus,
    );

    await adapter.onTick(createTestSnapshot([{ topic: "line/pump-001/rpm", value: 1500 }]));

    expectSingleError(adapter, bus, "mqtt:backpressure");
  });

  test("onTick does not throw when adapter is disconnected", async () => {
    const adapter = new MQTTAdapter();
    adapters.add(adapter);
    await adapter.start(createTestConfig());
    await adapter.stop();

    await expect(
      adapter.onTick(
        createTestSnapshot([
          {
            topic: "line/pump-001/rpm",
            value: 1100,
          },
        ]),
      ),
    ).resolves.toBeUndefined();
  });

  test("graceful stop marks adapter disconnected, is idempotent, and allows restart", async () => {
    const adapter = new MQTTAdapter();
    adapters.add(adapter);

    await adapter.start(createTestConfig());
    await adapter.stop();
    expect(adapter.getMetrics().connected).toBe(false);

    // Second stop should not throw (idempotent)
    await expect(adapter.stop()).resolves.toBeUndefined();
    expect(adapter.getMetrics().connected).toBe(false);

    await adapter.start(createTestConfig());
    expect(adapter.getMetrics().connected).toBe(true);
  });

  test("failed startup rolls back and adapter can start later", async () => {
    const adapter = new MQTTAdapter();
    adapters.add(adapter);

    await expect(
      adapter.start(
        createTestConfig({
          embedded: false,
          external: "://bad-url",
        }),
      ),
    ).rejects.toThrow(ProtocolAdapterError);

    expect(adapter.getMetrics().connected).toBe(false);

    await adapter.start(
      createTestConfig({
        embedded: false,
        external: sharedBrokerUrl,
      }),
    );
    expect(adapter.getMetrics().connected).toBe(true);
  });
});

describeIfTcp("MQTTAdapter scale and shutdown race", () => {
  const adapters = new Set<MQTTAdapter>();
  const clients = new Set<MqttClient>();

  afterEach(() => cleanupAdaptersAndClients(adapters, clients));

  test("publishes 200 topics across 10 ticks without errors", async () => {
    // Bug caught: O(n) hot-path issues, backpressure under realistic load, dropped messages
    const { adapter, brokerUrl } = await startExternalAdapterWithBroker({
      adapters,
    });

    // Build a 200-entry snapshot simulating 200 sensors
    const entries: TestSnapshotEntry[] = [];
    for (let i = 0; i < 200; i++) {
      entries.push({ topic: `plant/pump-${String(i).padStart(3, "0")}/rpm`, value: 1500 + i });
    }
    const snapshot = createTestSnapshot(entries);

    // Subscribe to all topics and collect messages from the last tick
    const subscriber = connect(brokerUrl, { reconnectPeriod: 0 });
    clients.add(subscriber);
    await waitForClientConnect(subscriber);
    await subscribe(subscriber, "plant/#");

    const received: string[] = [];
    subscriber.on("message", (topic) => {
      received.push(topic);
    });

    // Run 10 ticks with a small delay to avoid pathological backpressure
    for (let tick = 0; tick < 10; tick++) {
      await adapter.onTick(snapshot);
      await waitQuietly(20);
    }
    await waitQuietly(200);

    const metrics = adapter.getMetrics();
    // All 2000 messages should be published without backpressure at this pace
    expect(metrics.errorsCount).toBe(0);
    expect(metrics.messagesPublished).toBe(2000);
    // Subscriber should receive at least the 200 retained topics
    expect(received.length).toBeGreaterThanOrEqual(200);
  }, 10_000);

  test("yields between publish batches for large snapshots", async () => {
    let yieldCalls = 0;
    const adapter = new MQTTAdapter(undefined, {
      getStream: () => createMockStream(),
      publishBatchSize: 3,
      yieldToEventLoop: async () => {
        yieldCalls++;
      },
    });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const entries: TestSnapshotEntry[] = [];
    for (let i = 0; i < 8; i++) {
      entries.push({ topic: `plant/pump-${String(i).padStart(3, "0")}/rpm`, value: 1200 + i });
    }
    const snapshot = createTestSnapshot(entries);

    await adapter.onTick(snapshot);

    expect(adapter.getMetrics().messagesAttempted).toBe(8);
    // Batches: 3, 3, 2 => two inter-batch yields.
    expect(yieldCalls).toBe(2);
  });

  test("mid-tick backpressure defers remainder of the snapshot", async () => {
    const bus = createErrorBus();
    let forceBackpressure = false;
    const adapter = new MQTTAdapter(bus, {
      getStream: () => createMockStream(() => (forceBackpressure ? 20_000 : 0)),
      publishBatchSize: 3,
      yieldToEventLoop: async () => {
        forceBackpressure = true;
      },
    });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const entries: TestSnapshotEntry[] = [];
    for (let i = 0; i < 8; i++) {
      entries.push({ topic: `plant/pump-${String(i).padStart(3, "0")}/temp`, value: 70 + i });
    }
    const snapshot = createTestSnapshot(entries);

    await adapter.onTick(snapshot);

    const metrics = adapter.getMetrics();
    expect(metrics.messagesAttempted).toBe(3);
    expect(metrics.errorsCount).toBe(1);
    expect(bus.events.some((event) => event.context === "mqtt:backpressure")).toBe(true);
  });

  test("stop() triggered mid-loop halts further publish attempts and metrics stay stable", async () => {
    let wrapped = false;
    let publishCalls = 0;

    const adapter = new MQTTAdapter(undefined, {
      getStream: (client) => {
        if (!wrapped) {
          wrapped = true;
          const originalPublish = client.publish.bind(client);
          client.publish = ((...args: Parameters<typeof client.publish>) => {
            publishCalls++;
            if (publishCalls === 1) {
              void adapter.stop();
            }
            return originalPublish(...args);
          }) as typeof client.publish;
        }

        return createMockStream();
      },
    });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const entries: TestSnapshotEntry[] = [];
    for (let i = 0; i < 400; i++) {
      entries.push({ topic: `plant/pump-${String(i).padStart(3, "0")}/rpm`, value: 1000 + i });
    }
    const snapshot = createTestSnapshot(entries);

    await expect(adapter.onTick(snapshot)).resolves.toBeUndefined();
    await waitQuietly(100);

    const afterStop = adapter.getMetrics();
    expect(afterStop.connected).toBe(false);
    expect(afterStop.messagesAttempted).toBeLessThan(entries.length);

    const attemptedAtRest = afterStop.messagesAttempted;
    await waitQuietly(100);
    expect(adapter.getMetrics().messagesAttempted).toBe(attemptedAtRest);
  }, 5_000);

  test("coalesces overlapping ticks to the latest pending snapshot", async () => {
    const originalPublish = EmbeddedBroker.prototype.publish;
    let releaseFirstPublish: (value?: void | PromiseLike<void>) => void = () => {};
    let firstPublishBlocked = true;
    const publishedTopics: string[] = [];

    EmbeddedBroker.prototype.publish = (packet) => {
      publishedTopics.push(packet.topic);
      if (firstPublishBlocked) {
        firstPublishBlocked = false;
        return new Promise((resolve) => {
          releaseFirstPublish = resolve;
        });
      }
      return Promise.resolve();
    };

    try {
      const adapter = new MQTTAdapter(undefined, { publishBatchSize: 1 });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port: await reservePort() }));

      const firstTick = adapter.onTick(
        createTestSnapshot([
          { topic: "line/pump-001/rpm", value: 1500 },
          { topic: "line/pump-002/rpm", value: 1501 },
        ]),
      );
      await waitQuietly(20);

      const supersededTick = adapter.onTick(
        createTestSnapshot([{ topic: "line/pump-003/rpm", value: 1502 }]),
      );
      const latestTick = adapter.onTick(
        createTestSnapshot([{ topic: "line/pump-004/rpm", value: 1503 }]),
      );

      releaseFirstPublish(undefined);
      await Promise.all([firstTick, supersededTick, latestTick]);

      expect(publishedTopics).toEqual([
        "line/pump-001/rpm",
        "line/pump-002/rpm",
        "line/pump-004/rpm",
      ]);
      expect(adapter.getMetrics().messagesAttempted).toBe(3);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });
});

describeIfTcp("MQTTAdapter embedded drain budget", () => {
  const adapters = new Set<MQTTAdapter>();

  afterEach(async () => {
    for (const adapter of adapters) {
      await adapter.stop();
    }
    adapters.clear();
  });

  test("embedded drain budget caps publishes per cycle", async () => {
    // The EMBEDDED_DRAIN_BUDGET is 16_384. We create a snapshot larger than the
    // budget and verify that only up to the budget is published in one onTick.
    const publishedTopics: string[] = [];
    const originalPublish = EmbeddedBroker.prototype.publish;
    EmbeddedBroker.prototype.publish = (packet) => {
      publishedTopics.push(packet.topic);
      return Promise.resolve();
    };

    try {
      const adapter = new MQTTAdapter(undefined, { publishBatchSize: 2048 });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port: await reservePort() }));

      // Create a snapshot with 20_000 topics — larger than the 16_384 budget
      const entries: TestSnapshotEntry[] = [];
      for (let i = 0; i < 20_000; i++) {
        entries.push({
          topic: `budget/sensor-${String(i).padStart(5, "0")}/value`,
          value: i,
        });
      }
      const snapshot = createTestSnapshot(entries);

      await adapter.onTick(snapshot);
      expect(adapter.getMetrics().messagesAttempted).toBe(16_384);
      expect(publishedTopics.length).toBe(16_384);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("batch timeout emits a single error instead of per-publish timeouts", async () => {
    const bus = createErrorBus();
    const originalPublish = EmbeddedBroker.prototype.publish;
    // Make broker.publish() hang forever to trigger the batch timeout
    EmbeddedBroker.prototype.publish = () => new Promise(() => {});

    try {
      // Inject a short timeout (50ms) so the test doesn't wait 5s per batch
      const adapter = new MQTTAdapter(bus, {
        publishBatchSize: 3,
        embeddedPublishTimeoutMs: 50,
      });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port: await reservePort() }));

      const entries: TestSnapshotEntry[] = [];
      for (let i = 0; i < 5; i++) {
        entries.push({
          topic: `timeout/sensor-${i}/value`,
          value: i,
        });
      }
      const snapshot = createTestSnapshot(entries);

      await adapter.onTick(snapshot);

      // Should have emitted timeout errors at the batch level, not per-publish.
      // With 5 entries and batch size 3: 2 batches (3 + 2), each gets one timeout.
      // Assert on structured context, not error message strings.
      const publishErrors = bus.events.filter((e) => e.context === "mqtt:publish");
      expect(publishErrors.length).toBe(2);
      expect(publishErrors.every((e) => e.error instanceof Error)).toBe(true);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("late-resolving publishes within same lifecycle still count as confirmed", async () => {
    const bus = createErrorBus();
    const originalPublish = EmbeddedBroker.prototype.publish;
    const resolvers: Array<() => void> = [];

    // Broker.publish returns promises we control — they won't resolve until we say so
    EmbeddedBroker.prototype.publish = () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });

    try {
      const adapter = new MQTTAdapter(bus, {
        publishBatchSize: 512,
        embeddedPublishTimeoutMs: 50,
      });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port: await reservePort() }));

      const snapshot = createTestSnapshot([
        { topic: "ghost/sensor-1/value", value: 100 },
        { topic: "ghost/sensor-2/value", value: 200 },
      ]);

      // Tick fires, publishes time out
      await adapter.onTick(snapshot);

      const metrics = adapter.getMetrics();
      expect(metrics.messagesAttempted).toBe(2);
      expect(metrics.messagesPublished).toBe(0);
      expect(metrics.errorsCount).toBe(1); // one batch timeout

      // Now let the broker.publish promises resolve (late callbacks)
      for (const resolve of resolvers) resolve();
      // Flush publish promise callbacks.
      await Promise.resolve();

      // Within the same lifecycle (broker identity matches), the callbacks DO
      // increment messagesPublished because the publish DID succeed — the timeout
      // was a false alarm. This is correct: the metric tracks confirmed deliveries.
      expect(adapter.getMetrics().messagesPublished).toBe(2);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("ghost callbacks from a prior lifecycle do not pollute the new lifecycle", async () => {
    const originalPublish = EmbeddedBroker.prototype.publish;
    const resolvers: Array<() => void> = [];

    EmbeddedBroker.prototype.publish = () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });

    try {
      const port = await reservePort();
      const adapter = new MQTTAdapter(undefined, {
        publishBatchSize: 512,
        embeddedPublishTimeoutMs: 50,
      });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port }));

      const snapshot = createTestSnapshot([{ topic: "lifecycle/sensor-1/value", value: 42 }]);

      // Tick fires, publish times out — resolvers[0] holds the old promise
      await adapter.onTick(snapshot);
      expect(adapter.getMetrics().messagesAttempted).toBe(1);
      expect(adapter.getMetrics().messagesPublished).toBe(0);

      const oldResolvers = [...resolvers];
      resolvers.length = 0;

      // Stop and restart — new broker asset, metrics reset
      await adapter.stop();
      EmbeddedBroker.prototype.publish = originalPublish; // restore for real broker
      const port2 = await reservePort();
      await adapter.start(createTestConfig({ embedded: true, port: port2 }));

      expect(adapter.getMetrics().messagesPublished).toBe(0);
      expect(adapter.getMetrics().messagesAttempted).toBe(0);

      // Resolve the OLD lifecycle's promises (ghost callbacks)
      for (const resolve of oldResolvers) resolve();
      await Promise.resolve();

      // Ghost callbacks must NOT have incremented the new lifecycle's counters
      // because #embeddedBroker identity changed after stop()/start().
      expect(adapter.getMetrics().messagesPublished).toBe(0);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("RBE-filtered entries do not consume the drain budget", async () => {
    const publishedTopics: string[] = [];
    const originalPublish = EmbeddedBroker.prototype.publish;
    EmbeddedBroker.prototype.publish = (packet) => {
      publishedTopics.push(packet.topic);
      return Promise.resolve();
    };

    try {
      const adapter = new MQTTAdapter(undefined, { publishBatchSize: 2048 });
      adapters.add(adapter);
      await adapter.start(
        createTestConfig({
          embedded: true,
          port: await reservePort(),
          rbe: { enabled: true, deadband: 0 },
        }),
      );

      // Create a snapshot with 20_000 topics — larger than the 16_384 budget
      const entries: TestSnapshotEntry[] = [];
      for (let i = 0; i < 20_000; i++) {
        entries.push({
          topic: `rbe-budget/sensor-${String(i).padStart(5, "0")}/value`,
          value: i,
        });
      }
      const snapshot = createTestSnapshot(entries);

      // Tick 1: cold start, all 20_000 are new → only 16_384 published (budget cap).
      // Cursor advances past 16_384 entries; 3_616 remain unseen.
      await adapter.onTick(snapshot);
      expect(adapter.getMetrics().messagesAttempted).toBe(16_384);
      expect(adapter.getMetrics().messagesFiltered).toBe(0);

      // Tick 2 with the SAME snapshot: cursor resumes where tick 1 left off.
      // The 3_616 unseen entries are new to RBE → they publish (budget: 3_616 < 16_384).
      // The 16_384 entries from tick 1 are unchanged → RBE filters them (no budget cost).
      // Without the RBE exemption, the budget would cap again before all
      // 20_000 entries are processed. With it, all 20_000 are handled in one cycle.
      await adapter.onTick(snapshot);
      const metrics = adapter.getMetrics();
      expect(metrics.messagesAttempted).toBe(20_000); // 16_384 from tick 1 + 3_616 from tick 2
      expect(metrics.messagesFiltered).toBeGreaterThanOrEqual(16_384);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("stop() during batch timeout cleans up without hanging", async () => {
    const originalPublish = EmbeddedBroker.prototype.publish;
    // Broker.publish hangs forever
    EmbeddedBroker.prototype.publish = () => new Promise(() => {});

    try {
      const adapter = new MQTTAdapter(undefined, {
        publishBatchSize: 512,
        embeddedPublishTimeoutMs: 200,
      });
      adapters.add(adapter);
      await adapter.start(createTestConfig({ embedded: true, port: await reservePort() }));

      const snapshot = createTestSnapshot([{ topic: "race/sensor-1/value", value: 42 }]);

      // Fire onTick (won't resolve until timeout or stop)
      const tickPromise = adapter.onTick(snapshot);
      // Immediately stop
      const stopPromise = adapter.stop();
      adapters.delete(adapter);

      // Neither should throw or hang indefinitely
      await expect(tickPromise).resolves.toBeUndefined();
      await expect(stopPromise).resolves.toBeUndefined();

      expect(adapter.getMetrics().connected).toBe(false);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });
});

describeIfTcp("MQTTAdapter RBE", () => {
  const adapters = new Set<MQTTAdapter>();

  afterEach(async () => {
    for (const adapter of adapters) {
      await adapter.stop();
    }
    adapters.clear();
  });

  /** Creates an adapter with RBE config connected to the shared broker. */
  async function startWithRBE(
    sets: { adapters: Set<MQTTAdapter> },
    rbe: { enabled: boolean; deadband?: number },
  ): Promise<{ adapter: MQTTAdapter; brokerUrl: string }> {
    const adapter = new MQTTAdapter();
    sets.adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl, rbe }));
    return { adapter, brokerUrl: sharedBrokerUrl };
  }

  test("rbe filters unchanged numeric values within deadband", async () => {
    const { adapter } = await startWithRBE({ adapters }, { enabled: true, deadband: 1.0 });

    const snap1 = createTestSnapshot([{ topic: "line/pump-001/rpm", value: 1500 }]);
    const snap2 = createTestSnapshot([{ topic: "line/pump-001/rpm", value: 1500.5 }]);

    await adapter.onTick(snap1);
    await adapter.onTick(snap2); // change of 0.5, below deadband of 1.0

    const metrics = adapter.getMetrics();
    expect(metrics.messagesAttempted).toBe(1); // only first publish
    expect(metrics.messagesFiltered).toBe(1); // second was filtered
  });

  test("rbe always publishes quality changes", async () => {
    const { adapter } = await startWithRBE({ adapters }, { enabled: true, deadband: 100 });

    const snap1 = createTestSnapshot([
      { topic: "line/pump-001/rpm", value: 1500, quality: "good" },
    ]);
    const snap2 = createTestSnapshot([
      { topic: "line/pump-001/rpm", value: 1500, quality: "uncertain" },
    ]);

    await adapter.onTick(snap1);
    await adapter.onTick(snap2); // same value but quality changed

    const metrics = adapter.getMetrics();
    expect(metrics.messagesAttempted).toBe(2);
    expect(metrics.messagesFiltered).toBe(0);
  });

  test("rbe publishes string value changes", async () => {
    const { adapter } = await startWithRBE({ adapters }, { enabled: true, deadband: 0 });

    const snap1 = createTestSnapshot([{ topic: "line/pump-001/status", value: "running" }]);
    const snap2 = createTestSnapshot([{ topic: "line/pump-001/status", value: "running" }]);
    const snap3 = createTestSnapshot([{ topic: "line/pump-001/status", value: "faulted" }]);

    await adapter.onTick(snap1); // first → published
    await adapter.onTick(snap2); // same string → filtered
    await adapter.onTick(snap3); // different string → published

    const metrics = adapter.getMetrics();
    expect(metrics.messagesAttempted).toBe(2);
    expect(metrics.messagesFiltered).toBe(1);
  });

  test("rbe treats reappearing topics as first-publish after removal", async () => {
    const { adapter } = await startWithRBE({ adapters }, { enabled: true, deadband: 0.5 });

    const present = createTestSnapshot([{ topic: "line/pump-001/rpm", value: 1500 }]);
    const absent = createTestSnapshot([]);

    await adapter.onTick(present); // first publish
    await adapter.onTick(absent); // topic removed from snapshot
    await adapter.onTick(present); // same value reappears: should publish again

    const metrics = adapter.getMetrics();
    expect(metrics.messagesAttempted).toBe(2);
    expect(metrics.messagesFiltered).toBe(0);
  });
});

describeIfTcp("MQTTAdapter cursor rotation", () => {
  const adapters = new Set<MQTTAdapter>();

  afterEach(async () => {
    for (const adapter of adapters) {
      await adapter.stop();
    }
    adapters.clear();
  });

  test("cursor advances on backpressure skip for fair rotation", async () => {
    const bus = createErrorBus();

    // Control backpressure externally: on for ticks 1-2, off for tick 3
    let backpressured = true;
    const publishedTopics: string[] = [];
    let wrapped = false;

    const adapter = new MQTTAdapter(bus, {
      getStream: (client) => {
        if (!wrapped) {
          wrapped = true;
          const origPublish = client.publish.bind(client);
          client.publish = ((...args: Parameters<typeof client.publish>) => {
            publishedTopics.push(args[0] as string);
            return origPublish(...args);
          }) as typeof client.publish;
        }
        return createMockStream(() => (backpressured ? 999_999 : 0));
      },
    });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([
      { topic: "line/pump-001/rpm", value: 1500 },
      { topic: "line/pump-002/rpm", value: 1500 },
      { topic: "line/pump-003/rpm", value: 1500 },
      { topic: "line/pump-004/rpm", value: 1500 },
    ]);

    // Tick 1: backpressured — skip, cursor advances by 1
    await adapter.onTick(snapshot);
    // Tick 2: still backpressured — skip, cursor advances by 1 again
    await adapter.onTick(snapshot);

    expect(adapter.getMetrics().messagesAttempted).toBe(0);

    // Release backpressure — tick 3 should publish all 4 entries
    backpressured = false;
    await adapter.onTick(snapshot);

    expect(adapter.getMetrics().messagesAttempted).toBe(4);
    expect(publishedTopics).toEqual([
      "line/pump-003/rpm",
      "line/pump-004/rpm",
      "line/pump-001/rpm",
      "line/pump-002/rpm",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Delta pipeline tests
// ---------------------------------------------------------------------------

/** Creates a simple bus that satisfies MQTTAdapterBus for delta tests. */
function createDeltaBus() {
  const errors: Array<{ readonly error: Error; readonly context: string }> = [];

  type TickCompleteHandler = (event: {
    readonly graph: AssetGraphSnapshot;
    readonly delta: AssetGraphDelta;
  }) => void;
  type AssetRemovedHandler = (event: { readonly id: string }) => void;

  const tickCompleteHandlers = new Set<TickCompleteHandler>();
  const assetRemovedHandlers = new Set<AssetRemovedHandler>();

  const bus = {
    emit(_type: "engine:error", event: { readonly error: Error; readonly context: string }) {
      errors.push(event);
    },
    // biome-ignore lint/suspicious/noExplicitAny: test helper — broad handler type for bus compatibility
    on(type: string, handler: (...args: any[]) => void) {
      if (type === "tick:complete") tickCompleteHandlers.add(handler as TickCompleteHandler);
      if (type === "asset:removed") assetRemovedHandlers.add(handler as AssetRemovedHandler);
    },
    // biome-ignore lint/suspicious/noExplicitAny: test helper — broad handler type for bus compatibility
    off(type: string, handler: (...args: any[]) => void) {
      if (type === "tick:complete") tickCompleteHandlers.delete(handler as TickCompleteHandler);
      if (type === "asset:removed") assetRemovedHandlers.delete(handler as AssetRemovedHandler);
    },
  } as unknown as MQTTAdapterBus;

  return {
    bus,
    emitTickComplete(event: {
      readonly graph: AssetGraphSnapshot;
      readonly delta: AssetGraphDelta;
    }) {
      for (const h of tickCompleteHandlers) h(event);
    },
    emitAssetRemoved(event: { readonly id: string }) {
      for (const h of assetRemovedHandlers) h(event);
    },
    errors,
  };
}

describeIfTcp("MQTTAdapter delta pipeline", () => {
  const adapters = new Set<MQTTAdapter>();
  const clients = new Set<MqttClient>();

  afterEach(() => cleanupAdaptersAndClients(adapters, clients));

  async function readRetained(url: string) {
    const reader = connect(url, { reconnectPeriod: 0 });
    clients.add(reader);
    await waitForClientConnect(reader);
    const retained = new Map<string, string>();
    reader.on("message", (topic, payload, packet) => {
      if (packet.retain) retained.set(topic, payload.toString());
    });
    await subscribe(reader, "#");
    await waitUntil(() => retained.has("line/run_id") && retained.has("line/count"));
    return retained;
  }

  test("a retained reconnect stays idle during a publication hold and resumes from the latest graph", async () => {
    const broker = new EmbeddedBroker();
    await broker.start(0, "127.0.0.1");
    const external = `mqtt://127.0.0.1:${broker.port}`;
    let probes = 0;
    const adapter = new MQTTAdapter(undefined, {
      getStream: () => {
        probes++;
        return createMockStream();
      },
    });
    adapters.add(adapter);
    try {
      await adapter.start(
        createTestConfig({
          embedded: false,
          external,
          payload: "plain",
          reconnect: { initialDelayMs: 20, maxDelayMs: 50 },
        }),
      );
      const constant = { topic: "line/run_id", value: "run-1" };
      await adapter.onTick(createTestSnapshot([constant, { topic: "pump/rpm", value: 42 }]));
      await waitUntil(() => adapter.getMetrics().messagesPublished === 2);
      const release = adapter.pausePublication();
      const original = adapter.getClient();
      original?.stream.destroy();
      await adapter.onTick(createTestSnapshot([constant, { topic: "line/count", value: 1 }]));
      await waitUntil(() => adapter.getClient() !== original && adapter.getMetrics().connected);
      const idle = probes;
      await Bun.sleep(150);
      expect(probes).toBe(idle);
      expect(adapter.getMetrics().messagesAttempted).toBe(2);
      release();
      await adapter.onTick(createTestSnapshot([constant, { topic: "line/count", value: 2 }]));
      await waitUntil(() => adapter.getMetrics().messagesPublished === 5);
      expect(await readRetained(external)).toEqual(
        new Map([
          ["line/run_id", "run-1"],
          ["line/count", "2"],
        ]),
      );
    } finally {
      await cleanupAdaptersAndClients(adapters, clients);
      await broker.stop();
    }
  });

  for (const [deltaDriven, rbe] of [
    [true, false],
    [true, true],
    [false, true],
  ] as const) {
    test(`external reconnect restores current retained values (bus=${deltaDriven}, RBE=${rbe})`, async () => {
      const broker = new EmbeddedBroker();
      await broker.start(0, "127.0.0.1");
      const port = broker.port;
      const external = `mqtt://127.0.0.1:${port}`;
      const deltaBus = deltaDriven ? createDeltaBus() : undefined;
      const adapter = new MQTTAdapter(deltaBus?.bus);
      adapters.add(adapter);
      try {
        await adapter.start(
          createTestConfig({
            embedded: false,
            external,
            payload: "plain",
            rbe: { enabled: rbe },
            reconnect: { initialDelayMs: 20, maxDelayMs: 50 },
          }),
        );
        const constant = { topic: "line/run_id", value: "run-1" };
        await adapter.onTick(createTestSnapshot([constant, { topic: "line/count", value: 1 }]));
        await waitUntil(() => adapter.getMetrics().messagesPublished === 2);
        await broker.stop();
        await waitUntil(() => !adapter.getMetrics().connected);
        const offline = createTestSnapshot([constant, { topic: "removed/rpm", value: 42 }]);
        deltaBus?.emitTickComplete({
          graph: offline,
          delta: {
            memberChanged: [{ assetId: "removed", memberName: "rpm", value: 42, quality: "good" }],
          },
        });
        await adapter.onTick(offline);
        const current = createTestSnapshot([constant, { topic: "line/count", value: 2 }]);
        await adapter.onTick(current);
        await broker.start(port, "127.0.0.1");
        await waitUntil(() => adapter.getClient()?.connected === true);
        await waitUntil(() => adapter.getMetrics().messagesPublished === 4);
        expect(adapter.getMetrics().messagesAttempted).toBe(4);
        expect(await readRetained(external)).toEqual(
          new Map([
            ["line/run_id", "run-1"],
            ["line/count", "2"],
          ]),
        );
        await adapter.onTick(current);
        expect(adapter.getMetrics().messagesAttempted).toBe(4);
      } finally {
        await cleanupAdaptersAndClients(adapters, clients);
        await broker.stop();
      }
    });
  }

  for (const deltaDriven of [true, false]) {
    test(`repeated reconnect clears only previously retained, departed topics (bus=${deltaDriven})`, async () => {
      const broker = new EmbeddedBroker();
      await broker.start(0, "127.0.0.1");
      const external = `mqtt://127.0.0.1:${broker.port}`;
      const deltaBus = deltaDriven ? createDeltaBus() : undefined;
      let interrupt = false;
      let blocked = false;
      let deferred = false;
      let interruptedClient: MqttClient | null = null;
      const adapter = new MQTTAdapter(deltaBus?.bus, {
        publishBatchSize: 1,
        getStream: (client) => {
          if (blocked && client !== interruptedClient) deferred = true;
          return createMockStream(blocked ? 20000 : 0);
        },
        yieldToEventLoop: async () => {
          if (!interrupt) return;
          interrupt = false;
          blocked = true;
          interruptedClient = adapter.getClient();
          interruptedClient?.stream.destroy();
        },
      });
      adapters.add(adapter);
      try {
        await adapter.start(
          createTestConfig({
            embedded: false,
            external,
            payload: "plain",
            rbe: { enabled: true },
            reconnect: { initialDelayMs: 20, maxDelayMs: 50 },
          }),
        );
        const live = [
          { topic: "line/run_id", value: "run-1" },
          { topic: "line/count", value: 2 },
        ];
        const old = { topic: "pump/rpm", value: 42 };
        const original = createTestSnapshot([
          old,
          { topic: "line/run_id", value: "run-0" },
          { topic: "line/count", value: 1 },
        ]);
        await adapter.onTick(original);
        await waitUntil(() => adapter.getMetrics().messagesPublished === 3);
        expect((await readRetained(external)).get(old.topic)).toBe("42");
        const observer = connect(external, { reconnectPeriod: 0 });
        clients.add(observer);
        await waitForClientConnect(observer);
        const deletions: string[] = [];
        observer.on("message", (topic, payload) => {
          if (!payload.length) deletions.push(topic);
        });
        await subscribe(observer, "#");
        const publisher = adapter.getClient();
        if (!publisher) throw new Error("Missing publisher");
        publisher.once("close", () => {
          interrupt = true;
          if (deltaBus) {
            deltaBus.emitAssetRemoved({ id: "line" });
            const replacement = live.map((entry) => ({
              ...entry,
              metadata: { assetId: "replacement" },
            }));
            deltaBus.emitTickComplete({
              graph: createTestSnapshot([old, ...replacement]),
              delta: {
                memberChanged: [
                  { assetId: "replacement", memberName: "count", value: 2, quality: "good" },
                ],
              },
            });
            deltaBus.emitAssetRemoved({ id: "pump" });
          } else {
            void adapter.onTick(createTestSnapshot(live));
          }
        });
        publisher.stream.destroy();
        await waitUntil(() => deferred);
        if (!deltaDriven) {
          await adapter.onTick(createTestSnapshot([...live, { topic: old.topic, value: 99 }]));
          await adapter.onTick(createTestSnapshot(live));
        }
        blocked = false;
        await waitUntil(() => deletions.length > 0);
        expect(deletions).toEqual([old.topic]);
        expect(await readRetained(external)).toEqual(
          new Map([
            ["line/run_id", "run-1"],
            ["line/count", "2"],
          ]),
        );
      } finally {
        await cleanupAdaptersAndClients(adapters, clients);
        await broker.stop();
      }
    });
  }

  for (const embedded of [false, true]) {
    test(`seed drain respects removal and replacement during yield (embedded=${embedded})`, async () => {
      const { bus, emitAssetRemoved, emitTickComplete } = createDeltaBus();
      const broker = embedded ? null : new EmbeddedBroker();
      const constant = { topic: "line/run_id", value: "run-1" };
      const seed = createTestSnapshot([
        constant,
        { topic: "line/count", value: 1 },
        { topic: "pump/rpm", value: 42 },
      ]);
      let updateDuringYield = false;
      const adapter = new MQTTAdapter(bus, {
        publishBatchSize: 1,
        yieldToEventLoop: async () => {
          if (!updateDuringYield) return;
          updateDuringYield = false;
          emitAssetRemoved({ id: "pump" });
          emitTickComplete({
            graph: createTestSnapshot([constant, { topic: "line/count", value: 3 }]),
            delta: {
              memberChanged: [{ assetId: "line", memberName: "count", value: 3, quality: "good" }],
            },
          });
        },
      });
      adapters.add(adapter);
      try {
        await broker?.start(0, "127.0.0.1");
        await adapter.start(
          createTestConfig({
            embedded,
            payload: "plain",
            ...(broker && {
              external: `mqtt://127.0.0.1:${broker.port}`,
              reconnect: { initialDelayMs: 20, maxDelayMs: 50 },
            }),
          }),
        );
        let before = 0;
        if (broker) {
          const port = broker.port;
          await adapter.onTick(seed);
          await waitUntil(() => adapter.getMetrics().messagesPublished === 3);
          await broker.stop();
          await waitUntil(() => !adapter.getMetrics().connected);
          updateDuringYield = true;
          before = adapter.getMetrics().messagesAttempted;
          await broker.start(port, "127.0.0.1");
          await waitUntil(() => adapter.getClient()?.connected === true);
        } else {
          updateDuringYield = true;
          await adapter.onTick(seed);
        }
        const url = adapter.brokerUrl;
        if (!url) throw new Error("Missing broker URL");
        expect(await readRetained(url)).toEqual(
          new Map([
            ["line/run_id", "run-1"],
            ["line/count", "3"],
          ]),
        );
        expect(adapter.getMetrics().messagesAttempted - before).toBe(3);
      } finally {
        await cleanupAdaptersAndClients(adapters, clients);
        await broker?.stop();
      }
    });
  }

  test("adapter consumes delta through the bus while keeping onTick(graph)", async () => {
    const { bus, emitTickComplete } = createDeltaBus();
    const adapter = new MQTTAdapter(bus);
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([{ topic: "site/pump-100/rpm", value: 1500 }]);

    // Cold start: full projection publishes 1 value
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    // Emit delta via bus (simulates scheduler tick:complete)
    emitTickComplete({
      graph: snapshot,
      delta: {
        memberChanged: [
          { assetId: "site/pump-100", memberName: "rpm", value: 1600, quality: "good" },
        ],
      },
    });

    // onTick drains pending writes
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(2);
  });

  test("cold start seeds full state once", async () => {
    const { bus } = createDeltaBus();
    const adapter = new MQTTAdapter(bus);
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([
      { topic: "site/pump-200/rpm", value: 1500 },
      { topic: "site/pump-200/pressure", value: 3.5 },
    ]);

    // First tick: full projection seeds 2 values
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(2);

    // Second tick with no delta: no publishes
    const before = adapter.getMetrics().messagesAttempted;
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(before);
  });

  test("pending publishes coalesce to latest value per topic", async () => {
    const { bus, emitTickComplete } = createDeltaBus();
    const adapter = new MQTTAdapter(bus);
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([{ topic: "site/pump-300/rpm", value: 1500 }]);

    // Cold start
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    // Emit multiple deltas for the same member — should coalesce
    emitTickComplete({
      graph: snapshot,
      delta: {
        memberChanged: [
          { assetId: "site/pump-300", memberName: "rpm", value: 1600, quality: "good" },
        ],
      },
    });
    emitTickComplete({
      graph: snapshot,
      delta: {
        memberChanged: [
          { assetId: "site/pump-300", memberName: "rpm", value: 1700, quality: "good" },
        ],
      },
    });

    // One drain: only 1 publish (latest value 1700)
    const before = adapter.getMetrics().messagesAttempted;
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(before + 1);
  });

  test("removed assets clear pending and RBE caches", async () => {
    const { bus, emitTickComplete, emitAssetRemoved } = createDeltaBus();
    const adapter = new MQTTAdapter(bus);
    adapters.add(adapter);
    await adapter.start(
      createTestConfig({
        embedded: false,
        external: sharedBrokerUrl,
        rbe: { enabled: true, deadband: 0 },
      }),
    );

    const snapshot = createTestSnapshot([{ topic: "site/pump-400/rpm", value: 1500 }]);

    // Cold start
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    // Queue a delta write
    emitTickComplete({
      graph: snapshot,
      delta: {
        memberChanged: [
          { assetId: "site/pump-400", memberName: "rpm", value: 1600, quality: "good" },
        ],
      },
    });

    // Remove the asset before drain
    emitAssetRemoved({ id: "site/pump-400" });

    // onTick with empty snapshot — pending should have been cleared
    const before = adapter.getMetrics().messagesAttempted;
    await adapter.onTick({ assets: new Map() });
    expect(adapter.getMetrics().messagesAttempted).toBe(before);
  });

  test("removed retained assets publish tombstones", async () => {
    const { bus, emitAssetRemoved } = createDeltaBus();
    const originalPublish = EmbeddedBroker.prototype.publish;
    const publishedPackets: Array<{
      readonly topic: string;
      readonly payload: Buffer;
      readonly retain: boolean;
    }> = [];

    EmbeddedBroker.prototype.publish = (packet) => {
      publishedPackets.push({
        topic: packet.topic,
        payload: Buffer.isBuffer(packet.payload) ? packet.payload : Buffer.from(packet.payload),
        retain: Boolean(packet.retain),
      });
      return Promise.resolve();
    };

    try {
      const adapter = new MQTTAdapter(bus);
      adapters.add(adapter);
      await adapter.start(
        createTestConfig({ embedded: true, port: await reservePort(), retain: true }),
      );

      const snapshot = createTestSnapshot([{ topic: "site/pump-401/rpm", value: 1500 }]);
      await adapter.onTick(snapshot);
      expect(publishedPackets).toHaveLength(1);

      emitAssetRemoved({ id: "site/pump-401" });

      const tombstone = publishedPackets.at(-1);
      expect(publishedPackets).toHaveLength(2);
      expect(tombstone?.topic).toBe("site/pump-401/rpm");
      expect(tombstone?.payload.byteLength).toBe(0);
      expect(tombstone?.retain).toBe(true);
    } finally {
      EmbeddedBroker.prototype.publish = originalPublish;
    }
  });

  test("topic and metadata mapping matches full projection", async () => {
    const engineStartedAtMs = 1_700_000_000_000;
    const { bus, emitTickComplete } = createDeltaBus();
    const adapter = new MQTTAdapter(bus, { nowEpochMs: () => engineStartedAtMs });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([
      {
        topic: "delta-test/line-1/sensor-001/pressure",
        value: 12.5,
        timestamp: 99,
        quality: "good",
        metadata: { unit: "bar", assetId: "sensor-001", model: "sensor" },
      },
    ]);

    // Cold start: publishes via full projection
    const received = await collectMessages({
      url: sharedBrokerUrl,
      filter: "delta-test/#",
      clients,
      count: 1,
      trigger: async () => {
        await adapter.onTick(snapshot);
      },
    });

    expect(received[0]?.topic).toBe("delta-test/line-1/sensor-001/pressure");
    expect(received[0]?.payload).toEqual({
      value: 12.5,
      timestamp: engineStartedAtMs + 99_000,
      quality: "good",
      unit: "bar",
      assetId: "sensor-001",
      model: "sensor",
      dataType: "Double",
    });

    // Delta: same topic with new value
    // Use retain:false adapter to avoid picking up retained cold-start message
    const deltaReceived = await collectMessages({
      url: sharedBrokerUrl,
      filter: "delta-test/#",
      clients,
      count: 2,
      trigger: async () => {
        emitTickComplete({
          graph: snapshot,
          delta: {
            memberChanged: [
              {
                assetId: "sensor-001",
                memberName: "pressure",
                value: 15.0,
                quality: "good",
              },
            ],
          },
        });
        await adapter.onTick(snapshot);
      },
    });

    // Second message is the delta-driven publish (first is retained from cold start)
    const deltaMsg = deltaReceived.find((m) => m.payload["value"] === 15.0);
    expect(deltaMsg?.topic).toBe("delta-test/line-1/sensor-001/pressure");
    expect(deltaMsg?.payload["value"]).toBe(15.0);
  });

  test("delta projection uses the graph from the same tick:complete event", async () => {
    const { bus, emitTickComplete } = createDeltaBus();
    const adapter = new MQTTAdapter(bus);
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const firstSnapshot = createTestSnapshot([{ topic: "site/pump-old/rpm", value: 1500 }]);
    const secondSnapshot = createTestSnapshot([{ topic: "site/pump-new/rpm", value: 1600 }]);

    await adapter.onTick(firstSnapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    emitTickComplete({
      graph: secondSnapshot,
      delta: {
        memberChanged: [
          { assetId: "site/pump-new", memberName: "rpm", value: 1600, quality: "good" },
        ],
      },
    });

    await adapter.onTick(secondSnapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(2);
  });

  test("backpressure defers delta-driven publishes until the stream recovers", async () => {
    const { bus, emitTickComplete } = createDeltaBus();
    let backpressured = false;
    const adapter = new MQTTAdapter(bus, {
      getStream: () => createMockStream(() => (backpressured ? 32_768 : 0)),
    });
    adapters.add(adapter);
    await adapter.start(createTestConfig({ embedded: false, external: sharedBrokerUrl }));

    const snapshot = createTestSnapshot([{ topic: "site/pump-600/rpm", value: 1500 }]);
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    emitTickComplete({
      graph: createTestSnapshot([{ topic: "site/pump-600/rpm", value: 1600 }]),
      delta: {
        memberChanged: [
          { assetId: "site/pump-600", memberName: "rpm", value: 1600, quality: "good" },
        ],
      },
    });

    backpressured = true;
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(1);

    backpressured = false;
    await adapter.onTick(snapshot);
    expect(adapter.getMetrics().messagesAttempted).toBe(2);
  });
});
