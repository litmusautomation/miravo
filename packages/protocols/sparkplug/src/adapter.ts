import type { EventBus } from "@miravo/core";
import { EmbeddedBroker } from "@miravo/mqtt";
import type {
  AdapterMetrics,
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  MemberScalar,
  ProtocolAdapter,
  ProtocolConfig,
  SparkplugProtocolConfig,
} from "@miravo/shared";
import type { IPublishPacket, MqttClient } from "mqtt";
import { reserveBdSeq } from "./bdseq-store.ts";
import { isRebirth, processCommand } from "./commands.ts";
import { prepareConfig, publicEndpoint } from "./config.ts";
import {
  deviceCatalogChanged,
  deviceTags,
  schemaFingerprint,
  sparkplugTopic,
  validateGraph,
} from "./graph.ts";
import { bdSeqMetric, deviceMetrics, metricFingerprint, type SparkplugPayload } from "./payload.ts";
import {
  createSession,
  endSession,
  hostState,
  publishSessionMessage,
  sessionOperation,
  subscribeSession,
  waitForConnect,
} from "./session.ts";

export interface SparkplugAdapterOptions {
  readonly bus?: EventBus;
  readonly stateDirectory?: string; // Defaults to MIRAVO_HOME/protocol-state; contains sparkplug.sqlite.
  readonly getSnapshot: () => AssetGraphSnapshot;
  readonly writeMember: (
    assetId: string,
    member: string,
    value: MemberScalar,
  ) => { success: boolean; error?: string };
  readonly onError?: (error: Error) => void;
}

export class SparkplugAdapter implements ProtocolAdapter {
  readonly name = "sparkplug";
  #config: SparkplugProtocolConfig | null = null;
  #broker: EmbeddedBroker | null = null;
  #client: MqttClient | null = null;
  #url = "";
  #running = false;
  #starting = false;
  #ready = false;
  #born = false;
  #publicationPaused = false;
  #rebirthPending = false;
  #bdSeq = -1;
  #seq = 0;
  #deviceCount = 0;
  #hostOnline = false;
  #hostDisconnectPending = false;
  #hostTimestamp = -1;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #queue: Promise<void> = Promise.resolve();
  #stopping: Promise<void> | null = null;
  #pendingGraph: AssetGraphSnapshot | null = null;
  #drain: Promise<void> | null = null;
  #devices = new Map<string, Map<string, string>>();
  #pendingRemovals = new Set<string>();
  #schemas = new Map<string, string>();
  #subscriptions = new Set<string>();
  #published = 0;
  #attempted = 0;
  #filtered = 0;
  #errors = 0;
  #rejectedWrites = 0;
  #lastPublishMs = 0;

  readonly #removed = ({ id }: { readonly id: string }) => {
    void this.onAssetRemoved(id).catch(() => {});
  };
  readonly #created = () => {
    void this.onTick(this.options.getSnapshot()).catch(() => {});
  };
  constructor(private readonly options: SparkplugAdapterOptions) {}
  get endpoint(): string {
    return publicEndpoint(this.#url);
  }
  get port(): number | undefined {
    return this.#broker?.port;
  }
  async start(config: ProtocolConfig): Promise<void> {
    if (this.#running || this.#starting || this.#stopping)
      throw new Error(
        "Sparkplug adapter is already active. Await stop() before starting it again.",
      );
    const prepared = prepareConfig(this.#config, config);
    this.#config = prepared.current;
    if (prepared.hostChanged) this.#hostTimestamp = -1;
    validateGraph(this.options.getSnapshot(), this.#config);
    this.#starting = true;
    this.#running = true;
    this.options.bus?.on("asset:removed", this.#removed);
    this.options.bus?.on("asset:created", this.#created);
    try {
      if (this.#config.embedded) {
        this.#broker = new EmbeddedBroker();
        await this.#broker.start(this.#config.port, this.#config.host);
        const host =
          this.#config.host === "0.0.0.0"
            ? "127.0.0.1"
            : this.#config.host === "::"
              ? "[::1]"
              : this.#config.host.includes(":")
                ? `[${this.#config.host}]`
                : this.#config.host;
        this.#url = `mqtt://${host}:${this.#broker.port}`;
      } else {
        this.#url = this.#config.external ?? "";
      }
      await this.#enqueue(() => this.#connect());
    } catch (error) {
      await this.stop();
      throw error;
    } finally {
      this.#starting = false;
    }
  }

  onTick(graph: AssetGraphSnapshot): Promise<void> {
    if (!this.#running) return Promise.resolve();
    this.#pendingGraph = graph;
    if (this.#drain) return this.#drain;
    const drain = this.#enqueue(async () => {
      if (this.#pendingGraph && this.#running) {
        const snapshot = this.#pendingGraph;
        this.#pendingGraph = null;
        const client = this.#client;
        if (client?.connected && this.#ready && this.#born)
          await this.#syncDevices(client, snapshot);
      }
    });
    this.#drain = drain.finally(() => {
      this.#drain = null;
      if (this.#pendingGraph && this.#running) void this.onTick(this.#pendingGraph).catch(() => {});
    });
    return this.#drain;
  }

  onAssetRemoved(id: string): Promise<void> {
    this.#pendingRemovals.add(id);
    return this.#enqueue(async () => {
      const client = this.#client;
      await this.#flushRemovals(client);
      if (client?.connected && this.#born && this.#running)
        await this.#syncDevices(client, this.options.getSnapshot());
    });
  }

  async #flushRemovals(client: MqttClient | null): Promise<void> {
    for (const id of this.#pendingRemovals) {
      this.#pendingRemovals.delete(id);
      if (client?.connected && this.#born && !this.#publicationPaused && this.#devices.has(id))
        await this.#publish(client, "DDEATH", {}, id);
      this.#devices.delete(id);
      this.#schemas.delete(id);
      const topic = this.#topic("DCMD", id);
      if (client?.connected && this.#subscriptions.delete(topic))
        await sessionOperation(client, () => client.unsubscribeAsync(topic));
    }
  }

  stop(): Promise<void> {
    if (this.#stopping) return this.#stopping;
    this.#running = false;
    this.options.bus?.off("asset:removed", this.#removed);
    this.options.bus?.off("asset:created", this.#created);
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#stopping = this.#stop().finally(() => {
      this.#stopping = null;
    });
    return this.#stopping;
  }

  async #stop(): Promise<void> {
    await this.#queue;
    const client = this.#client;
    if (client) await this.#disconnect(client).catch((error: unknown) => this.#report(error));
    await this.#broker?.stop();
    this.#broker = null;
    this.#devices.clear();
    this.#schemas.clear();
    this.#pendingGraph = null;
    this.#pendingRemovals.clear();
  }

  getMetrics(): AdapterMetrics {
    return {
      connected: this.#client?.connected === true && this.#ready && this.#born,
      brokerConnected: this.#client?.connected === true,
      publishing:
        this.#client?.connected === true && this.#ready && this.#born && !this.#publicationPaused,
      waitingPrimaryHost:
        this.#client?.connected === true &&
        this.#ready &&
        Boolean(this.#config?.primaryHostId) &&
        !this.#hostOnline,
      messagesPublished: this.#published,
      messagesAttempted: this.#attempted,
      messagesFiltered: this.#filtered,
      errorsCount: this.#errors,
      rejectedWrites: this.#rejectedWrites,
      lastPublishMs: this.#lastPublishMs,
    };
  }

  introspect(): Record<string, unknown> {
    return {
      namespace: "spBv1.0",
      groupId: this.#config?.groupId,
      edgeNodeId: this.#config?.edgeNodeId,
      port: this.#broker?.port,
      born: this.#born,
      devices: this.#devices.size,
      primaryHostOnline: this.#hostOnline,
      bdSeq: this.#bdSeq,
      tags: deviceTags(this.options.getSnapshot(), (id) => this.#topic("DDATA", id)),
    };
  }

  #enqueue(task: () => Promise<void>): Promise<void> {
    const pending = this.#queue.then(task);
    this.#queue = pending.catch((error: unknown) => {
      this.#report(error);
      // A failed publish can create an unobservable seq gap. Re-establish births.
      this.#client?.stream.destroy();
    });
    return pending;
  }

  async #connect(): Promise<void> {
    const config = this.#config;
    if (!this.#running || !config) return;
    this.#bdSeq = reserveBdSeq(config.groupId, config.edgeNodeId, this.options.stateDirectory);
    this.#born = false;
    this.#ready = false;
    this.#hostOnline = false;
    this.#hostDisconnectPending = false;
    this.#subscriptions.clear();
    const client = createSession(config, this.#url, this.#bdSeq, this.#topic("NDEATH"));
    this.#client = client;
    client.on("error", (error) => this.#report(error));
    client.on("message", (topic, payload, packet) => {
      let acceptedState: ReturnType<typeof hostState>;
      if (topic === `spBv1.0/STATE/${config.primaryHostId}`) {
        acceptedState = hostState(payload, this.#hostTimestamp);
        if (!acceptedState) return;
        this.#hostTimestamp = acceptedState.timestamp;
        this.#hostOnline = acceptedState.online;
        if (!acceptedState.online) this.#hostDisconnectPending = true;
        this.#publicationPaused =
          this.#hostDisconnectPending || !acceptedState.online || this.#rebirthPending;
      } else if (topic === this.#topic("NCMD") && isRebirth(payload, packet)) {
        this.#rebirthPending = true;
        this.#publicationPaused = true;
      }
      void this.#enqueue(async () => {
        if (this.#client !== client || !this.#running || !client.connected) return;
        await this.#message(client, topic, payload, packet, acceptedState);
      }).catch(() => {});
    });
    client.once("close", () => {
      if (this.#client !== client) return;
      this.#client = null;
      this.#ready = false;
      this.#born = false;
      this.#scheduleReconnect();
    });
    try {
      await waitForConnect(client);
      if (!this.#running || this.#client !== client) return;
      await this.#subscribe(client, this.#topic("NCMD"));
      if (config.primaryHostId)
        await this.#subscribe(client, `spBv1.0/STATE/${config.primaryHostId}`);
      this.#ready = true;
      if (!config.primaryHostId || this.#hostOnline) await this.#birth(client);
    } catch (error) {
      if (this.#client === client && client.connected) await this.#disconnect(client);
      else {
        if (this.#client === client) this.#client = null;
        await endSession(client);
      }
      throw error;
    }
  }

  #scheduleReconnect(): void {
    if (!this.#running || this.#starting || this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#enqueue(async () => {
        try {
          await this.#connect();
        } catch (error) {
          this.#report(error);
          this.#scheduleReconnect();
        }
      });
    }, 1_000);
  }

  async #disconnect(client: MqttClient): Promise<void> {
    if (this.#client !== client) return;
    this.#ready = false;
    this.#born = false;
    try {
      if (client.connected)
        await this.#publish(
          client,
          "NDEATH",
          { metrics: [bdSeqMetric(this.#bdSeq)] },
          undefined,
          1,
        );
    } finally {
      this.#client = null;
      await endSession(client);
    }
  }

  async #subscribe(client: MqttClient, topic: string): Promise<void> {
    if (this.#subscriptions.has(topic)) return;
    await subscribeSession(client, topic);
    this.#subscriptions.add(topic);
  }

  async #birth(client: MqttClient): Promise<void> {
    if (
      !this.#running ||
      this.#client !== client ||
      !client.connected ||
      !this.#ready ||
      this.#hostDisconnectPending ||
      (this.#config?.primaryHostId && !this.#hostOnline)
    )
      return;
    const graph = this.options.getSnapshot();
    validateGraph(graph, this.#config);
    this.#born = false;
    this.#publicationPaused = false;
    this.#rebirthPending = false;
    this.#devices.clear();
    this.#schemas.clear();
    this.#seq = 0;
    this.#deviceCount = graph.assets.size;
    await this.#publish(client, "NBIRTH", {
      metrics: [
        bdSeqMetric(this.#bdSeq),
        { name: "Node Control/Rebirth", datatype: 11, booleanValue: false, timestamp: Date.now() },
        { name: "Devices/Count", datatype: 7, intValue: this.#deviceCount, timestamp: Date.now() },
      ],
    });
    for (const asset of graph.assets.values()) {
      if (
        !this.#running ||
        this.#hostDisconnectPending ||
        (this.#config?.primaryHostId && !this.#hostOnline)
      )
        return;
      await this.#deviceBirth(client, asset);
    }
    this.#born = !this.#config?.primaryHostId || this.#hostOnline;
  }

  async #deviceBirth(client: MqttClient, asset: AssetNodeSnapshot): Promise<void> {
    if ([...asset.memberDefs.values()].some((definition) => definition.access !== "read"))
      await this.#subscribe(client, this.#topic("DCMD", asset.id));
    if (this.#hostDisconnectPending || (this.#config?.primaryHostId && !this.#hostOnline)) return;
    const metrics = deviceMetrics(asset, true);
    await this.#publish(client, "DBIRTH", { metrics }, asset.id);
    this.#devices.set(
      asset.id,
      new Map(metrics.map((metric) => [metric.name ?? "", metricFingerprint(metric)])),
    );
    this.#schemas.set(asset.id, schemaFingerprint(asset));
  }

  async #syncDevices(client: MqttClient, graph: AssetGraphSnapshot): Promise<void> {
    if (this.#publicationPaused) return;
    await this.#flushRemovals(client);
    validateGraph(graph, this.#config);
    for (const id of this.#devices.keys()) {
      if (this.#publicationPaused) return;
      if (graph.assets.has(id)) continue;
      await this.#publish(client, "DDEATH", {}, id);
      this.#devices.delete(id);
      this.#schemas.delete(id);
      const topic = this.#topic("DCMD", id);
      if (this.#subscriptions.delete(topic))
        await sessionOperation(client, () => client.unsubscribeAsync(topic));
    }
    // A changed Device catalog requires the complete ordered BIRTH sequence.
    if (deviceCatalogChanged(graph, this.#devices, this.#schemas)) {
      await this.#birth(client);
      return;
    }
    if (graph.assets.size !== this.#deviceCount && !this.#publicationPaused) {
      await this.#publish(client, "NDATA", {
        metrics: [{ name: "Devices/Count", intValue: graph.assets.size, timestamp: Date.now() }],
      });
      this.#deviceCount = graph.assets.size;
    }
    for (const asset of graph.assets.values()) {
      if (this.#publicationPaused || !this.#running) return;
      const previous = this.#devices.get(asset.id);
      const metrics = deviceMetrics(asset, false).filter((metric) => {
        if (previous?.get(metric.name ?? "") !== metricFingerprint(metric)) return true;
        this.#filtered++;
        return false;
      });
      if (!metrics.length) continue;
      await this.#publish(client, "DDATA", { metrics }, asset.id);
      for (const metric of metrics) previous?.set(metric.name ?? "", metricFingerprint(metric));
    }
  }

  async #message(
    client: MqttClient,
    topic: string,
    bytes: Buffer,
    packet: IPublishPacket,
    acceptedState?: ReturnType<typeof hostState>,
  ): Promise<void> {
    if (acceptedState) {
      if (!acceptedState.online) {
        try {
          await this.#disconnect(client);
        } finally {
          this.#scheduleReconnect();
        }
      } else if (this.#ready && !this.#born) await this.#birth(client);
      return;
    }
    if (!this.#born) {
      this.#rejectedWrites++;
      return;
    }
    await processCommand({
      topic,
      nodeTopic: this.#topic("NCMD"),
      devicePrefix: `${this.#topic("DCMD")}/`,
      bytes,
      packet,
      snapshot: this.options.getSnapshot(),
      devices: this.#devices,
      write: this.options.writeMember,
      reject: () => {
        this.#rejectedWrites++;
      },
      rebirth: () => this.#birth(client),
      sync: () => {
        this.#pendingGraph = null;
        return this.#syncDevices(client, this.options.getSnapshot());
      },
    });
  }

  #topic(type: string, device?: string): string {
    return sparkplugTopic(this.#config, type, device);
  }

  async #publish(
    client: MqttClient,
    type: string,
    payload: SparkplugPayload,
    device?: string,
    qos: 0 | 1 = 0,
  ): Promise<void> {
    if (this.#client !== client || !client.connected)
      throw new Error(
        "Sparkplug MQTT session lost during publish. Reconnect and publish fresh birth certificates.",
      );
    this.#attempted++;
    this.#lastPublishMs = await publishSessionMessage(client, this.#topic(type, device), payload, {
      type,
      seq: this.#seq,
      qos,
    });
    if (type !== "NDEATH") this.#seq = (this.#seq + 1) % 256;
    this.#published++;
  }

  #report(error: unknown): void {
    this.#errors++;
    this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
  }
}
