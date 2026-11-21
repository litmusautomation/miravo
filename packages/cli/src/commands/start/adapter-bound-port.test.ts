import { afterEach, describe, expect, test } from "bun:test";
import type { EventEmitter } from "node:events";
import { createServer, type Server } from "node:net";
import { createEngine, type Engine } from "@miravo/core";
import { MiravoError, type ProtocolAdapter, type ProtocolConfig } from "@miravo/shared";
import { buildModbusEndpoint, buildMQTTEndpoint, buildOPCUAEndpoint } from "./adapter-config.ts";

async function canBindLocalTcp(): Promise<boolean> {
  const probe = createServer();
  return new Promise((resolve) => {
    const cleanup = () => {
      try {
        probe.close();
      } catch {}
    };

    (probe as unknown as EventEmitter).once("error", () => {
      cleanup();
      resolve(false);
    });
    (probe as unknown as EventEmitter).once("listening", () => {
      cleanup();
      resolve(true);
    });
    probe.listen(0, "127.0.0.1");
  });
}

async function createOccupiedServer(): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer();
  return await new Promise((resolve, reject) => {
    (server as unknown as EventEmitter).once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(
          new MiravoError(
            "Failed to resolve occupied TCP port.",
            "Retry the bound-port adapter test.",
          ),
        );
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

function createTestEngine(): Engine {
  return createEngine({
    factoryName: "bound-port-test",
    seed: 1,
    persistence: { enabled: false },
  });
}

class TcpPortProbeAdapter implements ProtocolAdapter {
  readonly name: string;
  #server: Server | null = null;
  port: number | undefined;

  constructor(name: string) {
    this.name = name;
  }

  async start(config: ProtocolConfig): Promise<void> {
    const server = createServer();
    const port = (config as { port?: number }).port ?? 0;
    const host = (config as { host?: string }).host ?? "127.0.0.1";
    await new Promise<void>((resolve, reject) => {
      (server as unknown as EventEmitter).once("error", reject);
      server.listen(port, host, () => {
        const address = server.address();
        if (!address || typeof address === "string") {
          server.close();
          reject(
            new MiravoError(
              `Failed to resolve ${this.name} test adapter TCP port.`,
              "Retry the bound-port adapter test.",
            ),
          );
          return;
        }
        this.port = address.port;
        this.#server = server;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.port = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async onTick(): Promise<void> {}

  getMetrics() {
    return {
      connected: this.#server !== null,
      messagesPublished: 0,
      messagesAttempted: 0,
      messagesFiltered: 0,
      errorsCount: 0,
      lastPublishMs: 0,
    };
  }
}

const TCP_AVAILABLE = await canBindLocalTcp();
const describeIfTcp = TCP_AVAILABLE ? describe : describe.skip;

describeIfTcp("start adapter bound ports", () => {
  const engines = new Set<Engine>();
  const servers = new Set<Server>();

  afterEach(async () => {
    for (const server of servers) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    servers.clear();
    for (const engine of engines) {
      await engine.stop();
    }
    engines.clear();
  });

  test("TCP-backed adapters expose OS-assigned ports through getAvailableAdapters", async () => {
    const engine = createTestEngine();
    engines.add(engine);

    engine.registerAvailableAdapter(
      "mqtt",
      async (config) => {
        const adapter = new TcpPortProbeAdapter("mqtt");
        await adapter.start(config);
        expect(adapter.port).toBeGreaterThan(0);
        return {
          adapter,
          endpoint: buildMQTTEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      {
        name: "mqtt",
        enabled: true,
        embedded: true,
        host: "127.0.0.1",
        port: 0,
        retain: false,
      },
    );
    engine.registerAvailableAdapter(
      "opcua",
      async (config) => {
        const adapter = new TcpPortProbeAdapter("opcua");
        await adapter.start(config);
        expect(adapter.port).toBeGreaterThan(0);
        return {
          adapter,
          endpoint: buildOPCUAEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      {
        name: "opcua",
        enabled: true,
        host: "127.0.0.1",
        port: 0,
        security: "none",
        factoryName: "bound-port-test",
      },
    );
    engine.registerAvailableAdapter(
      "modbus",
      async (config) => {
        const adapter = new TcpPortProbeAdapter("modbus");
        await adapter.start(config);
        expect(adapter.port).toBeGreaterThan(0);
        return {
          adapter,
          endpoint: buildModbusEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      {
        name: "modbus",
        enabled: true,
        host: "127.0.0.1",
        port: 0,
      },
    );

    for (const protocol of ["mqtt", "opcua", "modbus"] as const) {
      expect(
        engine.getAvailableAdapters().find((adapter) => adapter.name === protocol)?.boundPort,
      ).toBeUndefined();
      const result = await engine.enableAdapter(protocol);
      expect(result.success).toBe(true);
      const available = engine.getAvailableAdapters().find((adapter) => adapter.name === protocol);
      expect(available?.config["port"]).toBe(0);
      expect(available?.boundPort).toBeGreaterThan(0);
      expect(available?.boundPort).not.toBe(available?.config["port"]);
      await engine.disableAdapter(protocol);
      expect(
        engine.getAvailableAdapters().find((adapter) => adapter.name === protocol)?.boundPort,
      ).toBeUndefined();
    }
  }, 30_000);

  test("failed adapter start leaves boundPort undefined", async () => {
    const engine = createTestEngine();
    engines.add(engine);
    const occupied = await createOccupiedServer();
    servers.add(occupied.server);

    engine.registerAvailableAdapter(
      "mqtt",
      async (config) => {
        const adapter = new TcpPortProbeAdapter("mqtt");
        expect(adapter.port).toBeUndefined();
        await adapter.start(config);
        return {
          adapter,
          endpoint: buildMQTTEndpoint(config, adapter.port),
          boundPort: adapter.port,
        };
      },
      {
        name: "mqtt",
        enabled: true,
        embedded: true,
        host: "127.0.0.1",
        port: occupied.port,
        retain: false,
      },
    );

    const result = await engine.enableAdapter("mqtt");
    expect(result.success).toBe(false);
    const available = engine.getAvailableAdapters()[0];
    expect(available?.enabled).toBe(false);
    expect(available?.boundPort).toBeUndefined();
  });
});

describe("buildOPCUAEndpoint", () => {
  const wildcard = { name: "opcua", enabled: true, host: "0.0.0.0", port: 4840 } as ProtocolConfig;

  test("keeps the server's advertised URL when it parses", () => {
    expect(buildOPCUAEndpoint(wildcard, 4840, "opc.tcp://plant-pc.local:4840")).toBe(
      "opc.tcp://plant-pc.local:4840",
    );
  });

  test("falls back to the bound address when the advertised hostname is not a valid URL host", () => {
    expect(buildOPCUAEndpoint(wildcard, 4841, "opc.tcp://02:00:5e:10:00:01:4841")).toBe(
      "opc.tcp://127.0.0.1:4841",
    );
  });
});
