import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine } from "@miravo/core";
import { OPCUAAdapter } from "@miravo/opcua";
import { S7Adapter } from "@miravo/s7";
import type { ProbeContext, ProbeSelection } from "./types.ts";

// Real adapters own wire fidelity; these fixtures exercise client evidence and lifecycle.
export async function clientFixture(protocol: "opcua" | "s7") {
  const home = await mkdtemp(join(tmpdir(), `miravo-probe-${protocol}-`));
  const engine = createEngine({
    factoryName: "probe-clients",
    seed: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "probe-pump" },
    members: {
      bool: { kind: "variable", data_type: "Boolean", access: "read", default: true },
      dint: { kind: "variable", data_type: "Int32", access: "read", default: -123456 },
      word: { kind: "variable", data_type: "UInt16", access: "read", default: 60000 },
      dword: { kind: "variable", data_type: "UInt32", access: "read", default: 4000000000 },
      real: { kind: "variable", data_type: "Float", access: "read", default: 1.25 },
      double: { kind: "variable", data_type: "Double", access: "readwrite", default: -42.125 },
      string: { kind: "variable", data_type: "String", access: "readwrite", default: "Café" },
    },
  });
  engine.runtime.spawn("probe-pump", 1, { unsBasePath: "probe/plant" });
  const adapter =
    protocol === "opcua"
      ? new OPCUAAdapter(engine.bus, engine)
      : new S7Adapter(engine.bus, engine, { stateDirectory: home });
  engine.registerAvailableAdapter(
    protocol,
    async () => {
      await adapter.start({
        name: protocol,
        enabled: true,
        host: "127.0.0.1",
        port: 0,
        security: "none",
        mappingId: "probe-test",
        factoryName: "probe-test",
      });
      return {
        adapter,
        boundPort: adapter.port,
        endpoint: `${protocol === "opcua" ? "opc.tcp" : "s7"}://127.0.0.1:${adapter.port}`,
      };
    },
    { host: "127.0.0.1", port: 0, security: "none" },
  );
  const enabled = await engine.enableAdapter(protocol);
  if (!enabled.success) throw new Error(enabled.message);
  await adapter.onTick(engine.graph.snapshot());
  const selections: ProbeSelection[] = engine.getManifest().tags.flatMap((tag) => {
    const address = tag.protocols[protocol];
    return address ? [{ tag, address }] : [];
  });
  return {
    engine,
    adapter,
    home,
    selections,
    context(timeoutMs = 5000, selected = selections): ProbeContext {
      const port = adapter.port;
      if (!port) throw new Error("Fixture listener did not report an actual port");
      return {
        endpoint: `${protocol === "opcua" ? "opc.tcp" : "s7"}://127.0.0.1:${port}`,
        host: "127.0.0.1",
        port,
        selections: selected,
        samples: 2,
        intervalMs: 10,
        deadline: Date.now() + timeoutMs,
        signal: AbortSignal.timeout(timeoutMs),
        ...(protocol === "opcua"
          ? { protocol, config: { security: "none" as const } }
          : { protocol, config: { rack: 0 as const, slot: 2 as const } }),
      };
    },
    async close() {
      await engine.stop();
      await rm(home, { recursive: true, force: true });
    },
  };
}

// Real TCP peer that accepts but never speaks either protocol: exercises the
// dependency's pending handshake and forced connection cleanup, not a fake driver.
export async function silentListener() {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP port");
  let closed = false;
  return {
    port: address.port,
    sockets,
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

export const scalarValues = new Map<string, number | string | boolean>([
  ["bool", true],
  ["dint", -123456],
  ["word", 60000],
  ["dword", 4000000000],
  ["real", 1.25],
  ["double", -42.125],
  ["string", "Café"],
]);
