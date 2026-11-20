import type { Server, Socket } from "node:net";
import { createServer } from "node:net";
import { getNodeErrorCode, ProtocolAdapterError, toError } from "@miravo/shared";
import type Aedes from "aedes";
import type { PublishPacket } from "aedes";
import { createBroker } from "aedes";

/**
 * Default aedes internal message-processing concurrency. Controls how many
 * in-flight messages the broker processes in parallel via its fastparallel queue.
 * Raised from the default (100) to match the higher drain budget and reduce
 * backpressure stalls when the adapter burst-publishes between ticks.
 * Configurable via `broker_concurrency` in the MQTT protocol config.
 */
const DEFAULT_EMBEDDED_BROKER_CONCURRENCY = 500;

/**
 * Embedded aedes MQTT broker lifecycle wrapper used by the MQTT adapter.
 * Encapsulates aedes + TCP server boot/shutdown and exposes effective bound port.
 */
class EmbeddedBroker {
  #broker: Aedes | null = null;
  #server: Server | null = null;
  #sockets: Set<Socket> = new Set();
  #port = 0;
  readonly #clientSubscriptions = new Map<string, Set<string>>();

  /** Clients currently connected to the broker. */
  get clientCount(): number {
    return this.#broker?.connectedClients ?? 0;
  }

  /** Topic filters held by connected clients (internal server-side subscriptions excluded). */
  get subscriptionCount(): number {
    let total = 0;
    for (const topics of this.#clientSubscriptions.values()) total += topics.size;
    return total;
  }

  /** True when the TCP server has been created and not yet stopped. */
  get isRunning(): boolean {
    return this.#server !== null;
  }

  /** Effective bound port. When started with 0 this returns the OS-assigned port. */
  get port(): number {
    return this.#port;
  }

  /** True when the broker asset exists and can accept direct server-side publishes. */
  get isReady(): boolean {
    return this.#broker !== null && this.#server !== null;
  }

  /**
   * Starts the embedded broker on the requested port.
   * @param port TCP port (0 allows OS-assigned ephemeral port).
   * @param host Bind host address.
   * @param concurrency Aedes internal message-processing concurrency.
   */
  async start(port: number, host = "127.0.0.1", concurrency?: number): Promise<void> {
    if (this.#server || this.#broker) {
      throw new ProtocolAdapterError(
        "mqtt",
        "Embedded broker is already running.",
        "Call `stop()` before starting the embedded broker again.",
      );
    }

    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new ProtocolAdapterError(
        "mqtt",
        `Invalid MQTT port "${port}" for embedded broker.`,
        "Set `protocols.mqtt.port` to an integer between 0 and 65535.",
      );
    }

    const broker = createBroker({
      concurrency: concurrency ?? DEFAULT_EMBEDDED_BROKER_CONCURRENCY,
    });
    this.#trackClientSubscriptions(broker);
    const server = createServer((socket) => {
      this.#trackSocket(socket);
      broker.handle(socket);
    });

    try {
      await this.#listen(server, port, host);

      const address = server.address();
      if (!address || typeof address === "string") {
        throw new ProtocolAdapterError(
          "mqtt",
          "Unable to resolve bound port for embedded broker.",
          "Use a numeric MQTT TCP port and retry.",
        );
      }

      this.#broker = broker;
      this.#server = server;
      this.#port = address.port;
    } catch (error) {
      await this.#cleanupFailedStart(server, broker);
      throw this.#toStartError(error, port);
    }
  }

  /**
   * Stops broker and TCP server. Safe to call multiple times.
   * Closes the TCP server FIRST to stop inbound data flow before draining
   * the broker, preventing aedes from accumulating more messages during shutdown.
   */
  async stop(): Promise<void> {
    const broker = this.#broker;
    const server = this.#server;

    this.#broker = null;
    this.#server = null;
    this.#port = 0;

    const tasks: Promise<void>[] = [];

    if (server) {
      const closeServer = this.#closeServer(server);
      this.#endTrackedSockets();
      tasks.push(closeServer, this.#destroyTrackedSocketsAfterGrace());
    }

    if (broker) {
      tasks.push(this.#closeBroker(broker));
    }

    const results = await Promise.allSettled(tasks);
    this.#sockets.clear();
    this.#clientSubscriptions.clear();
    const failed = results.find((result) => result.status === "rejected");
    if (failed) {
      throw toError(failed.reason);
    }
  }

  /** Publish directly into the embedded broker without a loopback MQTT client hop. */
  publish(packet: PublishPacket): Promise<void> {
    const broker = this.#broker;
    if (!broker || !this.#server) {
      return Promise.reject(
        new ProtocolAdapterError(
          "mqtt",
          "Embedded broker is not running.",
          "Start the embedded broker before publishing, or switch to an external broker URL.",
        ),
      );
    }

    return new Promise((resolve, reject) => {
      try {
        broker.publish(packet, (error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      } catch (error) {
        reject(toError(error));
      }
    });
  }

  /** Resolves when the TCP server starts listening or rejects on bind failure. */
  #listen(server: Server, port: number, host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      // Cast to EventEmitter — Bun's Server type is missing .once/.off declarations
      const emitter = server as unknown as import("node:events").EventEmitter;
      const onListening = () => {
        emitter.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        emitter.off("listening", onListening);
        reject(error);
      };

      emitter.once("listening", onListening);
      emitter.once("error", onError);
      server.listen(port, host);
    });
  }

  /**
   * Closes aedes broker asset with a bounded timeout to prevent hanging shutdown.
   * At high message volumes (10K+ in-flight), aedes' internal fastseries/fastparallel
   * callback chain can overflow the call stack during close(). We catch RangeError
   * and resolve anyway — the broker is being torn down regardless.
   */
  #closeBroker(broker: Aedes): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(), 5_000);
      try {
        broker.close(() => {
          clearTimeout(timer);
          resolve();
        });
      } catch (error) {
        clearTimeout(timer);
        // aedes fastseries/fastparallel can overflow the call stack when
        // draining thousands of queued messages during close(). The broker
        // is being destroyed — swallow the RangeError and proceed.
        if (error instanceof RangeError) {
          resolve();
          return;
        }
        throw error;
      }
    });
  }

  /** Closes the TCP server with a bounded timeout, tolerating already-closed races. */
  #closeServer(server: Server): Promise<void> {
    if (!server.listening) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(), 5_000);
      server.close((error) => {
        clearTimeout(timer);
        if (!error) {
          resolve();
          return;
        }

        const code = getNodeErrorCode(error);
        // server can already be closed by race with failed start/stop cleanup
        if (code === "ERR_SERVER_NOT_RUNNING") {
          resolve();
          return;
        }

        reject(error);
      });
    });
  }

  #trackClientSubscriptions(broker: Aedes): void {
    broker.on("subscribe", (subscriptions, client) => {
      const topics = this.#clientSubscriptions.get(client.id) ?? new Set<string>();
      for (const { topic } of subscriptions) topics.add(topic);
      this.#clientSubscriptions.set(client.id, topics);
    });
    broker.on("unsubscribe", (unsubscriptions, client) => {
      const topics = this.#clientSubscriptions.get(client.id);
      for (const topic of unsubscriptions) topics?.delete(topic);
    });
    broker.on("clientDisconnect", (client) => {
      this.#clientSubscriptions.delete(client.id);
    });
  }

  #trackSocket(socket: Socket): void {
    this.#sockets.add(socket);
    socket.once("close", () => {
      this.#sockets.delete(socket);
    });
  }

  #endTrackedSockets(): void {
    for (const socket of this.#sockets) {
      try {
        socket.end();
      } catch {
        // Ignore socket races during shutdown.
      }
    }
  }

  #destroyTrackedSocketsAfterGrace(): Promise<void> {
    if (this.#sockets.size === 0) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      setTimeout(() => {
        for (const socket of this.#sockets) {
          try {
            socket.destroy();
          } catch {
            // Ignore socket races during shutdown.
          }
        }
        resolve();
      }, 500);
    });
  }

  /** Clears local state and attempts to close all resources after start failure. */
  async #cleanupFailedStart(server: Server, broker: Aedes): Promise<void> {
    this.#broker = null;
    this.#server = null;
    this.#port = 0;

    const closeServer = this.#closeServer(server);
    this.#endTrackedSockets();
    await Promise.allSettled([
      closeServer,
      this.#destroyTrackedSocketsAfterGrace(),
      this.#closeBroker(broker),
    ]);
    this.#sockets.clear();
    this.#clientSubscriptions.clear();
  }

  /** Maps startup failures to user-actionable protocol adapter errors. */
  #toStartError(error: unknown, port: number): ProtocolAdapterError {
    if (error instanceof ProtocolAdapterError) {
      return error;
    }

    const code = getNodeErrorCode(error);
    if (code === "EADDRINUSE") {
      return new ProtocolAdapterError(
        "mqtt",
        `Embedded MQTT broker failed to start because port ${port} is already in use.`,
        `Stop the process using port ${port} or set \`protocols.mqtt.port\` to a free port.`,
      );
    }

    const startError = toError(error);
    return new ProtocolAdapterError(
      "mqtt",
      `Embedded MQTT broker failed to start: ${startError.message}`,
      "Verify broker port/network settings and retry.",
    );
  }
}

export { EmbeddedBroker };
