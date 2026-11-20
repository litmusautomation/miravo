import { afterEach, describe, expect, test } from "bun:test";
import type { EventEmitter } from "node:events";
import type { Server } from "node:net";
import { createServer } from "node:net";
import { ProtocolAdapterError } from "@miravo/shared";
import { EmbeddedBroker } from "./embedded.ts";

function getBoundPort(server: Server): number {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server to have an AddressInfo address.");
  }
  return address.port;
}

function waitForListening(server: Server, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Server did not start listening within ${timeoutMs}ms.`));
    }, timeoutMs);

    const emitter = server as unknown as EventEmitter;
    const cleanup = () => {
      clearTimeout(timer);
      emitter.off("listening", onListening);
      emitter.off("error", onError);
    };

    const onListening = () => {
      cleanup();
      resolve();
    };

    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };

    emitter.once("listening", onListening);
    emitter.once("error", onError);
  });
}

function closeNetServer(server: Server): Promise<void> {
  if (!server.listening) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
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

const describeIfTcp = (await canBindLocalTcp()) ? describe : describe.skip;

describeIfTcp("EmbeddedBroker", () => {
  const brokers = new Set<EmbeddedBroker>();

  afterEach(async () => {
    for (const broker of brokers) {
      await broker.stop();
    }
    brokers.clear();
  });

  test("starts and reports the actual bound port", async () => {
    const broker = new EmbeddedBroker();
    brokers.add(broker);

    await broker.start(0);

    expect(broker.isRunning).toBe(true);
    expect(broker.port).toBeGreaterThan(0);
  });

  test("rejects double start", async () => {
    const broker = new EmbeddedBroker();
    brokers.add(broker);

    await broker.start(0);

    await expect(broker.start(0)).rejects.toThrow(ProtocolAdapterError);
  });

  test("rejects port-in-use with actionable error", async () => {
    const occupiedServer = createServer();
    try {
      occupiedServer.listen(0, "127.0.0.1");
      await waitForListening(occupiedServer);
      const occupiedPort = getBoundPort(occupiedServer);

      const broker = new EmbeddedBroker();
      brokers.add(broker);

      await expect(broker.start(occupiedPort)).rejects.toThrow(ProtocolAdapterError);
    } finally {
      await closeNetServer(occupiedServer);
    }
  });

  test("stop is idempotent", async () => {
    const broker = new EmbeddedBroker();
    brokers.add(broker);

    await broker.stop();
    await broker.start(0);
    await broker.stop();
    await expect(broker.stop()).resolves.toBeUndefined();
  });
});
