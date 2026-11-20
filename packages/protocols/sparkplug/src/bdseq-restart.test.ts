import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SparkplugAdapter } from "./adapter.ts";
import { externalBroker, observe, runtimeStack, state, until } from "./test-fixtures.ts";

test("process restart advances birth/death identity before CONNECT", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-bdseq-restart-"));
  const broker = await externalBroker();
  const observer = await observe(broker.url);
  const children: ReturnType<typeof Bun.spawn>[] = [];
  let releaseDeath: (() => void) | undefined;
  let heldDeath = false;
  broker.broker.authorizePublish = (_client, packet, done) => {
    if (packet.topic.includes("/NDEATH/") && !heldDeath) {
      heldDeath = true;
      releaseDeath = () => done(null);
    } else done(null);
  };
  const launch = () => {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
      import { SparkplugAdapter } from ${JSON.stringify(join(import.meta.dir, "adapter.ts"))};
      import { runtimeStack } from ${JSON.stringify(join(import.meta.dir, "test-fixtures.ts"))};
      const stack = runtimeStack();
      const adapter = new SparkplugAdapter({ getSnapshot: () => stack.graph.snapshot(), writeMember: () => ({ success: false }) });
      await adapter.start({ name: 'sparkplug', enabled: true, embedded: false, external: ${JSON.stringify(broker.url)}, groupId: 'Restart', edgeNodeId: 'Node' });
      await new Promise(() => {});
    `,
      ],
      { env: { ...process.env, MIRAVO_HOME: home }, stdout: "ignore", stderr: "pipe" },
    );
    children.push(child);
    return child;
  };
  try {
    const first = launch();
    await until(() => observer.frames.some((frame) => frame.topic.includes("/NBIRTH/")), 15_000);
    first.kill("SIGKILL");
    await first.exited;
    await until(() => releaseDeath !== undefined);
    launch();
    await until(
      () => observer.frames.filter((frame) => frame.topic.includes("/NBIRTH/")).length === 2,
    );
    expect(observer.frames.some((frame) => frame.topic.includes("/NDEATH/"))).toBe(false);
    releaseDeath?.();
    releaseDeath = undefined;
    await until(() => observer.frames.some((frame) => frame.topic.includes("/NDEATH/")));
    const births = observer.frames.filter((frame) => frame.topic.includes("/NBIRTH/"));
    const counter = (frame: (typeof observer.frames)[number] | undefined) =>
      frame?.metrics.find((metric) => metric.name === "bdSeq")?.longValue;
    expect(broker.connects.map((connect) => connect.bdSeq)).toEqual([0, 1]);
    expect(births.map(counter)).toEqual([0, 1]);
    const oldDeath = observer.frames.find((frame) => frame.topic.includes("/NDEATH/"));
    expect(counter(oldDeath)).toBe(0);
    expect(counter(oldDeath)).not.toBe(counter(births[1]));
  } finally {
    releaseDeath?.();
    for (const child of children) child.kill("SIGKILL");
    await Promise.all(children.map((child) => child.exited));
    await observer.client.endAsync(true);
    await broker.close();
    await rm(home, { recursive: true, force: true });
  }
}, 30_000);

test("corrupt counter state refuses MQTT CONNECT without replacing the evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "miravo-bdseq-corrupt-"));
  const broker = await externalBroker();
  const stack = runtimeStack();
  const adapter = new SparkplugAdapter({
    stateDirectory: directory,
    getSnapshot: () => stack.graph.snapshot(),
    writeMember: () => ({ success: false }),
  });
  const path = join(directory, "sparkplug.sqlite");
  await Bun.write(path, "damaged counter database");
  try {
    await expect(
      adapter.start({
        name: "sparkplug",
        enabled: true,
        embedded: false,
        external: broker.url,
        groupId: "G",
        edgeNodeId: "N",
      }),
    ).rejects.toThrow("Cannot reserve Sparkplug bdSeq");
    expect(broker.connects).toHaveLength(0);
    expect(await Bun.file(path).text()).toBe("damaged counter database");
  } finally {
    await adapter.stop();
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("external broker delivers Last Will; reconnect increments bdSeq, stale host death is ignored", async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), "miravo-bdseq-reconnect-"));
  const broker = await externalBroker();
  const stack = runtimeStack();
  const adapter = new SparkplugAdapter({
    stateDirectory,
    getSnapshot: () => stack.graph.snapshot(),
    writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
  });
  const observer = await observe(broker.url);
  const config = {
    name: "sparkplug",
    enabled: true,
    embedded: false,
    external: broker.url,
    groupId: "G",
    edgeNodeId: "N",
    primaryHostId: "host",
  };
  try {
    await state(observer.client, true, 200);
    await adapter.start(config);
    await until(() => observer.frames.some((frame) => frame.topic.includes("/DBIRTH/")));
    await state(observer.client, false, 199);
    await Bun.sleep(25);
    expect(adapter.getMetrics().connected).toBe(true);
    expect(observer.frames.filter((frame) => frame.topic.includes("/NDEATH/"))).toHaveLength(0);
    const edge = [...broker.clients.values()].find((client) => client.id.startsWith("miravo-sp-"));
    if (!edge) throw new Error("Missing real Edge Node MQTT client");
    edge.conn.destroy();
    await until(() =>
      observer.frames.some(
        (frame) => frame.topic.includes("/NDEATH/") && frame.metrics[0]?.longValue === 0,
      ),
    );
    await state(observer.client, true, 201);
    await until(() =>
      observer.frames.some(
        (frame) =>
          frame.topic.includes("/NBIRTH/") &&
          frame.metrics.find((metric) => metric.name === "bdSeq")?.longValue === 1,
      ),
    );
    await state(observer.client, false, 201);
    await until(() =>
      observer.frames.some(
        (frame) => frame.topic.includes("/NDEATH/") && frame.metrics[0]?.longValue === 1,
      ),
    );
    await until(() => broker.connects.length >= 3);
    expect(adapter.introspect()["born"]).toBe(false);
    await state(observer.client, true, 202);
    await until(() => adapter.introspect()["born"] === true);
    expect(broker.connects.slice(0, 3).map((connection) => connection.bdSeq)).toEqual([0, 1, 2]);
    for (let sequence = broker.connects.length; sequence <= 256; sequence++) {
      await adapter.stop();
      await adapter.start(config);
      await until(() => adapter.introspect()["born"] === true);
    }
    expect(broker.connects.map((connection) => connection.bdSeq)).toEqual(
      Array.from({ length: 257 }, (_, index) => index % 256),
    );
    await until(
      () =>
        observer.frames
          .filter((frame) => frame.topic.includes("/NBIRTH/"))
          .at(-1)
          ?.metrics.find((metric) => metric.name === "bdSeq")?.longValue === 0,
    );
    expect(
      observer.frames
        .filter((frame) => frame.topic.includes("/NBIRTH/"))
        .at(-1)
        ?.metrics.find((metric) => metric.name === "bdSeq")?.longValue,
    ).toBe(0);
  } finally {
    await adapter.stop();
    await observer.client.endAsync(true);
    await broker.close();
    await rm(stateDirectory, { recursive: true, force: true });
  }
}, 20000);
