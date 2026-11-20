import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreStack, createPumpModel } from "../../../../core/src/test-fixtures.ts";
import { S7Adapter } from "../adapter.ts";
import type { S7DataBlock } from "../mapping.ts";

interface Client {
  initiateConnection(
    options: { port: number; host: string; rack: number; slot: number },
    cb: (error?: Error) => void,
  ): void;
  addItems(items: string[]): void;
  readAllItems(cb: (bad: boolean, values: Record<string, unknown>) => void): void;
  writeItems(items: string | string[], values: unknown, cb: (bad: boolean) => void): void;
  dropConnection(cb?: () => void): void;
}
const require = createRequire(import.meta.url);
const Nodes7 = require("nodes7") as new (options: { silent: boolean }) => Client;

test("adapter propagates the startup allocation deadline and can retry after expiry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "miravo-s7-deadline-"));
  const adapter = new S7Adapter(undefined, undefined, { stateDirectory: directory });
  const config = { name: "s7", enabled: true, port: 0, mappingId: "deadline" };
  try {
    await expect(adapter.start(config, { deadlineMs: performance.now() - 1 })).rejects.toThrow(
      "deadline reached after 0 attempts",
    );
    expect(adapter.port).toBeUndefined();
    expect(adapter.getMetrics().connected).toBe(false);
    await adapter.start(config, { deadlineMs: performance.now() + 1_000 });
    expect(adapter.port).toBeGreaterThanOrEqual(49152);
    expect(adapter.getMetrics().connected).toBe(true);
  } finally {
    await adapter.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("nodes7 reads/writes all scalar types and rejected requests never mutate runtime", async () => {
  const directory = mkdtempSync(join(tmpdir(), "miravo-s7-adapter-"));
  const { runtime, graph, bus } = createCoreStack();
  runtime.registerModel(
    createPumpModel({
      members: {
        bool: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
        dint: { kind: "variable", data_type: "Int32", access: "readwrite", default: -123456 },
        word: { kind: "variable", data_type: "UInt16", access: "readwrite", default: 60000 },
        dword: { kind: "variable", data_type: "UInt32", access: "readwrite", default: 4000000000 },
        real: {
          kind: "variable",
          data_type: "Float",
          access: "readwrite",
          default: 1.25,
          eu_range: [0, 10],
        },
        double: { kind: "variable", data_type: "Double", access: "readwrite", default: 123.5 },
        string: { kind: "variable", data_type: "String", access: "readwrite", default: "Café" },
        readonly: { kind: "variable", data_type: "Float", access: "read", default: 5 },
      },
    }),
  );
  runtime.spawn("pump", 1);
  const adapter = new S7Adapter(bus, { runtime, graph }, { stateDirectory: directory });
  const client = new Nodes7({ silent: true });
  const write = (address: string | string[], value: unknown) =>
    new Promise<boolean>((resolve) => client.writeItems(address, value, resolve));
  const read = () =>
    new Promise<Record<string, unknown>>((resolve, reject) =>
      client.readAllItems((bad, values) =>
        bad ? reject(new Error("S7 read failed")) : resolve(values),
      ),
    );
  try {
    await adapter.start({ name: "s7", enabled: true, port: 0, mappingId: "integration" });
    const port = adapter.port;
    if (!port) throw new Error("Automatic S7 port was not reported");
    expect(port).toBeGreaterThanOrEqual(49152);
    const blocks = adapter.introspect()["dataBlocks"] as S7DataBlock[];
    const members = blocks[0]?.members;
    if (!members) throw new Error("Missing mapped members");
    const address = (name: string) => {
      const found = members.find((m) => m.memberName === name);
      if (!found) throw new Error(`Missing ${name}`);
      return found.address;
    };
    await new Promise<void>((resolve, reject) =>
      client.initiateConnection({ host: "127.0.0.1", port, rack: 0, slot: 2 }, (error) =>
        error ? reject(error) : resolve(),
      ),
    );
    client.addItems(members.map((m) => m.address));
    const values = await read();
    for (const [name, value] of Object.entries({
      bool: true,
      dint: -123456,
      word: 60000,
      dword: 4000000000,
      real: 1.25,
      double: 123.5,
      string: "Café",
      readonly: 5,
    }))
      expect(values[address(name)]).toBe(value);
    for (const [name, value] of Object.entries({
      bool: false,
      dint: -7654321,
      word: 12345,
      dword: 3000000000,
      real: 7.5,
      double: -42.125,
      string: "État",
    })) {
      expect(await write(address(name), value)).toBe(false);
      expect(runtime.getAsset("pump-001")?.members.get(name)?.value).toBe(value);
      expect((await read())[address(name)]).toBe(value);
    }
    const real = members.find((m) => m.memberName === "real");
    const bool = members.find((m) => m.memberName === "bool");
    if (!real || !bool) throw new Error("Missing fixture members");
    for (const [tag, value] of [
      [address("readonly"), 9],
      [address("real"), 11],
      [address("real"), NaN],
      [`DB1,BYTE${real.byteOffset}`, 255],
      [`DB1,X${bool.byteOffset}.1`, true],
      ["DB999,REAL0", 5],
    ] as const)
      expect(await write(tag, value)).toBe(true);
    expect(runtime.getAsset("pump-001")?.members.get("real")?.value).toBe(7.5);
    expect(runtime.getAsset("pump-001")?.members.get("readonly")?.value).toBe(5);
    expect(runtime.getAsset("pump-001")?.members.get("bool")?.value).toBe(false);
    // S7 multi-item requests are per-item atomic, not atomic across unrelated items.
    expect(await write([address("real"), address("readonly")], [8, 9])).toBe(true);
    expect(runtime.getAsset("pump-001")?.members.get("real")?.value).toBe(8);
    expect(runtime.getAsset("pump-001")?.members.get("readonly")?.value).toBe(5);
    await adapter.onTick(graph.snapshot());
    expect((await read())[address("real")]).toBe(8);
    expect(adapter.getMetrics().rejectedWrites).toBeGreaterThanOrEqual(7);

    const queuedWriter = async () => {
      const script = `const S7 = require(${JSON.stringify(require.resolve("nodes7"))});
        const client = new S7({silent:true});
        setTimeout(()=>process.exit(2), 3000);
        client.initiateConnection({host:"127.0.0.1",port:${port},rack:0,slot:2}, error=>{
          if(error) process.exit(3);
          console.log("READY");
          setTimeout(()=>client.writeItems(${JSON.stringify(address("real"))}, 9, bad=>{
            console.log(bad ? "REJECTED" : "ACCEPTED");
            client.dropConnection(); process.exit(bad ? 0 : 1);
          }),50);
        });`;
      const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe" });
      const reader = child.stdout.getReader();
      const ready = await reader.read();
      expect(new TextDecoder().decode(ready.value)).toContain("READY");
      return { child, reader };
    };
    const timedOut = await queuedWriter();
    Bun.sleepSync(500);
    expect(await timedOut.child.exited).toBe(0);
    expect(new TextDecoder().decode((await timedOut.reader.read()).value)).toContain("REJECTED");
    await Bun.sleep(20);
    expect(runtime.getAsset("pump-001")?.members.get("real")?.value).toBe(8);
    const stopping = await queuedWriter();
    Bun.sleepSync(100);
    await adapter.stop();
    expect(await stopping.child.exited).toBe(0);
    expect(new TextDecoder().decode((await stopping.reader.read()).value)).toContain("REJECTED");
    expect(runtime.getAsset("pump-001")?.members.get("real")?.value).toBe(8);
  } finally {
    client.dropConnection(() => {});
    await adapter.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);

test("S7 startup validates initial values and later conversion failures degrade until recovery", async () => {
  const directory = mkdtempSync(join(tmpdir(), "miravo-s7-start-"));
  const { runtime, graph, bus } = createCoreStack();
  runtime.registerModel(
    createPumpModel({
      members: {
        text: { kind: "variable", data_type: "String", access: "readwrite", default: "你好" },
      },
    }),
  );
  runtime.spawn("pump", 1);
  const portProbe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portProbe.port;
  portProbe.stop(true);
  if (!port) throw new Error("No free port");
  const target = { runtime, graph };
  const adapter = new S7Adapter(bus, target, { stateDirectory: directory });
  const config = { name: "s7" as const, enabled: true, port, mappingId: "startup" };
  try {
    await expect(adapter.start(config)).rejects.toThrow("S7 STRING requires");
    expect(adapter.getMetrics().connected).toBe(false);
    expect(adapter.port).toBeUndefined();
    expect(adapter.introspect()["dataBlocks"]).toEqual([]);
    const free = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
    free.stop(true);

    expect(runtime.setMembersAtomic("pump-001", [{ member: "text", value: "Ready" }]).success).toBe(
      true,
    );
    await adapter.start(config);
    expect(adapter.getMetrics().connected).toBe(true);
    expect((adapter.introspect()["dataBlocks"] as S7DataBlock[])[0]?.members[0]?.memberName).toBe(
      "text",
    );
    expect(runtime.setMembersAtomic("pump-001", [{ member: "text", value: "你好" }]).success).toBe(
      true,
    );
    await expect(adapter.onTick(graph.snapshot())).rejects.toThrow("S7 STRING requires");
    expect(adapter.getMetrics().connected).toBe(false);
    expect(adapter.introspect()["dataBlocks"]).toEqual([]);
    expect(
      runtime.setMembersAtomic("pump-001", [{ member: "text", value: "Recovered" }]).success,
    ).toBe(true);
    await adapter.onTick(graph.snapshot());
    expect(adapter.getMetrics().connected).toBe(true);
    expect((adapter.introspect()["dataBlocks"] as S7DataBlock[])[0]?.members[0]?.memberName).toBe(
      "text",
    );
  } finally {
    await adapter.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
