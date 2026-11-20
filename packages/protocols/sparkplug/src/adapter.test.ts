import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SparkplugAdapter } from "./adapter.ts";
import {
  backpressuredTick,
  command,
  externalBroker,
  observe,
  pauseDeviceSocket,
  runtimeStack,
  state,
  until,
} from "./test-fixtures.ts";

describe("Sparkplug real MQTT sessions", () => {
  let stateDirectory: string;
  beforeEach(async () => {
    stateDirectory = await mkdtemp(join(tmpdir(), "miravo-sparkplug-wire-"));
  });
  afterEach(async () => {
    await rm(stateDirectory, { recursive: true, force: true });
  });
  test.each(["external", "embedded"] as const)(
    "%s: birth, changed data, writes, rebirth and dynamic devices",
    async (mode) => {
      const stack = runtimeStack();
      const broker = mode === "external" ? await externalBroker() : undefined;
      const errors: Error[] = [];
      const adapter = new SparkplugAdapter({
        stateDirectory,
        bus: stack.bus,
        getSnapshot: () => stack.graph.snapshot(),
        writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
        onError: (error) => errors.push(error),
      });
      let observer: Awaited<ReturnType<typeof observe>> | undefined;
      try {
        await adapter.start({
          name: "sparkplug",
          enabled: true,
          embedded: mode === "embedded",
          port: 0,
          ...(broker ? { external: broker.url } : {}),
          groupId: "G",
          edgeNodeId: "N",
          primaryHostId: "host",
        });
        observer = await observe(adapter.endpoint);
        expect(observer.frames).toHaveLength(0);
        expect(adapter.getMetrics()).toMatchObject({
          connected: false,
          brokerConnected: true,
          publishing: false,
          waitingPrimaryHost: true,
        });
        await state(observer.client, true, 100);
        await until(
          () => observer?.frames.some((frame) => frame.topic.includes("/DBIRTH/")) === true,
        );
        expect(adapter.getMetrics()).toMatchObject({
          connected: true,
          brokerConnected: true,
          publishing: true,
          waitingPrimaryHost: false,
        });
        const birth = observer.frames[0];
        expect(birth?.topic).toBe("spBv1.0/G/NBIRTH/N");
        expect(birth?.seq).toBe(0);
        expect(birth?.metrics.find((metric) => metric.name === "bdSeq")).toMatchObject({
          datatype: 4,
          longValue: 0,
        });
        expect(
          birth?.metrics.find((metric) => metric.name === "Node Control/Rebirth"),
        ).toMatchObject({ datatype: 11, booleanValue: false });
        expect(birth?.metrics.find((metric) => metric.name === "Devices/Count")).toMatchObject({
          datatype: 7,
          intValue: 1,
        });
        expect(observer.frames[1]?.seq).toBe(1);
        expect(
          observer.frames[1]?.metrics.find((metric) => metric.name === "signed"),
        ).toMatchObject({
          datatype: 3,
          intValue: 4_294_967_295,
        });
        const baseline = observer.frames.length;
        await adapter.onTick(stack.graph.snapshot());
        await Bun.sleep(15);
        expect(observer.frames).toHaveLength(baseline);
        const member = stack.graph.getNode("pump-001")?.members.get("readback");
        if (!member) throw new Error("Missing readback");
        stack.graph
          .getNode("pump-001")
          ?.members.set("readback", { ...member, quality: "uncertain" });
        await adapter.onTick(stack.graph.snapshot());
        await until(
          () => observer?.frames.some((frame) => frame.topic.includes("/DDATA/")) === true,
        );
        const quality = observer.frames.at(-1)?.metrics[0];
        expect(quality).toMatchObject({
          name: "readback",
          properties: { keys: ["Quality"], values: [{ type: 3, intValue: 0 }] },
        });
        expect(quality?.datatype).toBeUndefined();
        stack.graph.getNode("pump-001")?.members.set("readback", { ...member, quality: "good" });
        await adapter.onTick(stack.graph.snapshot());
        await until(
          () => observer?.frames.at(-1)?.metrics[0]?.properties?.values[0]?.intValue === 192,
        );
        await command(observer.client, "spBv1.0/G/DCMD/N/pump-001", [
          { name: "setpoint", doubleValue: 8 },
        ]);
        await until(() => stack.graph.getNode("pump-001")?.members.get("setpoint")?.value === 8);
        const rejected = adapter.getMetrics().rejectedWrites ?? 0;
        await command(observer.client, "spBv1.0/G/DCMD/N/pump-001", [
          { name: "setpoint", doubleValue: 11 },
          { name: "readback", doubleValue: 3 },
          { name: "count", doubleValue: 2 },
          { name: "signed", intValue: 4_294_967_294 },
        ]);
        await until(() => (adapter.getMetrics().rejectedWrites ?? 0) === rejected + 3);
        expect(stack.graph.getNode("pump-001")?.members.get("setpoint")?.value).toBe(8);
        expect(stack.graph.getNode("pump-001")?.members.get("readback")?.value).toBe(1);
        expect(stack.graph.getNode("pump-001")?.members.get("signed")?.value).toBe(-2);
        if (mode === "external") {
          for (let value = 0; value <= 256; value++) {
            stack.runtime.writeMember("pump-001", "count", value);
            await adapter.onTick(stack.graph.snapshot());
          }
          await until(
            () =>
              observer?.frames
                .at(-1)
                ?.metrics.some((metric) => metric.name === "count" && metric.intValue === 256) ===
              true,
          );
          const ordered = observer.frames.filter((frame) => frame.seq !== undefined);
          for (let index = 1; index < ordered.length; index++)
            expect(ordered[index]?.seq).toBe(((ordered[index - 1]?.seq ?? -1) + 1) % 256);
          expect(ordered.filter((frame) => frame.seq === 0).length).toBeGreaterThanOrEqual(2);
        }
        const prior = observer.frames.length;
        await command(observer.client, "spBv1.0/G/NCMD/N", [
          { name: "Node Control/Rebirth", booleanValue: true },
        ]);
        await until(
          () =>
            observer?.frames.slice(prior).some((frame) => frame.topic.includes("/DBIRTH/")) ===
            true,
        );
        const rebirth = observer.frames
          .slice(prior)
          .find((frame) => frame.topic.includes("/NBIRTH/"));
        expect(rebirth?.seq).toBe(0);
        expect(rebirth?.metrics.find((metric) => metric.name === "bdSeq")?.longValue).toBe(0);
        const addition = observer.frames.length;
        stack.runtime.spawn("pump", 1);
        await until(
          () =>
            observer?.frames.some((frame) => frame.topic.endsWith("/DBIRTH/N/pump-002")) === true,
        );
        const added = observer.frames.slice(addition);
        expect(added.slice(0, 3).map((frame) => frame.topic.split("/")[2])).toEqual([
          "NBIRTH",
          "DBIRTH",
          "DBIRTH",
        ]);
        expect(added[0]?.seq).toBe(0);
        expect(added[0]?.metrics.find((metric) => metric.name === "Devices/Count")?.intValue).toBe(
          2,
        );
        stack.runtime.remove("pump-002");
        await until(
          () =>
            observer?.frames.some((frame) => frame.topic.endsWith("/DDEATH/N/pump-002")) === true,
        );
        await until(
          () =>
            observer?.frames.some(
              (frame) => frame.topic.includes("/NDATA/") && frame.metrics[0]?.intValue === 1,
            ) === true,
        );
        await adapter.stop();
        await until(() => observer?.frames.at(-1)?.topic.includes("/NDEATH/") === true);
        expect(observer.frames.at(-1)?.seq).toBeUndefined();
        expect(observer.frames.at(-1)?.metrics).toHaveLength(1);
        for (const frame of observer.frames.filter((frame) =>
          /\/(?:NBIRTH|DBIRTH|NDATA|DDATA|DDEATH)\//u.test(frame.topic),
        )) {
          expect(frame.qos).toBe(0);
          expect(frame.retain).toBe(false);
          expect(frame.timestamp).toBeGreaterThan(Date.now() - 10_000);
          for (const metric of frame.metrics)
            expect(metric.timestamp).toBeGreaterThan(Date.now() - 10_000);
        }
        if (broker)
          expect(broker.connects).toEqual([
            { clean: true, willQos: 1, willRetain: false, bdSeq: 0 },
          ]);
        expect(errors).toEqual([]);
      } finally {
        await adapter.stop();
        await observer?.client.endAsync(true);
        await broker?.close();
      }
    },
  );

  test("queued device writes run before a replenished tick under real socket backpressure", async () => {
    const broker = await externalBroker();
    const stack = runtimeStack();
    stack.runtime.spawn("pump", 100);
    const adapter = new SparkplugAdapter({
      stateDirectory,
      getSnapshot: () => stack.graph.snapshot(),
      writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
    });
    const observer = await observe(broker.url);
    let tick: Promise<void> | undefined;
    let edge: ReturnType<typeof pauseDeviceSocket> | undefined;
    try {
      await adapter.start({
        name: "sparkplug",
        enabled: true,
        embedded: false,
        external: broker.url,
        groupId: "G",
        edgeNodeId: "N",
      });
      await until(
        () => observer.frames.filter((frame) => frame.topic.includes("/DBIRTH/")).length === 101,
      );
      const paused = await backpressuredTick(adapter, stack, broker);
      edge = paused.edge;
      tick = paused.tick;
      await command(observer.client, "spBv1.0/G/DCMD/N/pump-001", [
        { name: "signed", intValue: 4_294_967_291 },
      ]);
      await until(() => observer.frames.some((frame) => frame.topic.includes("/DCMD/")));
      await Bun.sleep(20);
      for (const id of stack.graph.getNodes().keys()) stack.runtime.writeMember(id, "count", 2);
      void adapter.onTick(stack.graph.snapshot()).catch(() => {});
      edge.resume();
      await tick;
      await until(() =>
        observer.frames.some(
          (frame) =>
            frame.topic.endsWith("/DDATA/N/pump-001") &&
            frame.metrics.some((metric) => metric.name === "count" && metric.intValue === 2),
        ),
      );
      const next = observer.frames.find(
        (frame) =>
          frame.topic.endsWith("/DDATA/N/pump-001") &&
          frame.metrics.some((metric) => metric.name === "count" && metric.intValue === 2),
      );
      expect(next?.metrics.find((metric) => metric.name === "signed")?.intValue).toBe(
        4_294_967_291,
      );
      expect(stack.graph.getNode("pump-001")?.members.get("signed")?.value).toBe(-5);
    } finally {
      edge?.resume();
      await tick?.catch(() => {});
      await adapter.stop();
      await observer.client.endAsync(true);
      await broker.close();
    }
  });
  test("accepted offline STATE cannot be lost behind newer online STATE", async () => {
    const broker = await externalBroker();
    const stack = runtimeStack();
    stack.runtime.spawn("pump", 100);
    const adapter = new SparkplugAdapter({
      stateDirectory,
      getSnapshot: () => stack.graph.snapshot(),
      writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
    });
    const observer = await observe(broker.url);
    let paused: Awaited<ReturnType<typeof backpressuredTick>> | undefined;
    try {
      await adapter.start({
        name: "sparkplug",
        enabled: true,
        embedded: false,
        external: broker.url,
        groupId: "G",
        edgeNodeId: "N",
        primaryHostId: "host",
      });
      await state(observer.client, true, 200);
      await until(
        () => observer.frames.filter((frame) => frame.topic.includes("/DBIRTH/")).length === 101,
      );
      paused = await backpressuredTick(adapter, stack, broker);
      await state(observer.client, false, 201);
      await state(observer.client, true, 202);
      await Bun.sleep(20);
      paused.edge.resume();
      await paused.tick;
      await until(() =>
        observer.frames.some(
          (frame) => frame.topic.includes("/NDEATH/") && frame.metrics[0]?.longValue === 0,
        ),
      );
      await until(() =>
        observer.frames.some(
          (frame) =>
            frame.topic.includes("/NBIRTH/") &&
            frame.metrics.find((metric) => metric.name === "bdSeq")?.longValue === 1,
        ),
      );
      expect(broker.connects.map((connection) => connection.bdSeq)).toEqual([0, 1]);
    } finally {
      paused?.edge.resume();
      await paused?.tick.catch(() => {});
      await adapter.stop();
      await observer.client.endAsync(true);
      await broker.close();
    }
  }, 10000);
  test("same-ID replacement is never published before the removed Device's death", async () => {
    const broker = await externalBroker();
    const stack = runtimeStack();
    stack.runtime.spawn("pump", 100);
    const adapter = new SparkplugAdapter({
      stateDirectory,
      bus: stack.bus,
      getSnapshot: () => stack.graph.snapshot(),
      writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
    });
    const observer = await observe(broker.url);
    let edge: ReturnType<typeof pauseDeviceSocket> | undefined;
    try {
      await adapter.start({
        name: "sparkplug",
        enabled: true,
        embedded: false,
        external: broker.url,
        groupId: "G",
        edgeNodeId: "N",
      });
      await until(
        () => observer.frames.filter((frame) => frame.topic.includes("/DBIRTH/")).length === 101,
      );
      edge = pauseDeviceSocket(stack, broker);
      const published = adapter.getMetrics().messagesPublished;
      await command(observer.client, "spBv1.0/G/DCMD/N/pump-001", [
        { name: "signed", intValue: 4_294_967_291 },
      ]);
      await Bun.sleep(100);
      expect(adapter.getMetrics().messagesPublished - published).toBeLessThan(101);
      void adapter.onTick(stack.graph.snapshot()).catch(() => {});
      stack.runtime.remove("pump-001");
      stack.runtime.spawn("pump", 1, { assetName: "pump-001" });
      stack.runtime.writeMember("pump-001", "label", "replacement");
      const boundary = observer.frames.length;
      edge.resume();
      await until(() =>
        observer.frames
          .slice(boundary)
          .some(
            (frame) =>
              frame.topic.endsWith("/DBIRTH/N/pump-001") &&
              frame.metrics.some(
                (metric) => metric.name === "label" && metric.stringValue === "replacement",
              ),
          ),
      );
      const frames = observer.frames.slice(boundary);
      const death = frames.findIndex((frame) => frame.topic.endsWith("/DDEATH/N/pump-001"));
      const replacement = frames.findIndex(
        (frame) =>
          frame.topic.endsWith("/pump-001") &&
          frame.metrics.some((metric) => metric.name === "count" && metric.intValue === 0),
      );
      expect(death).toBeGreaterThanOrEqual(0);
      expect(replacement).toBeGreaterThan(death);
      expect(frames[replacement]?.topic).toBe("spBv1.0/G/DBIRTH/N/pump-001");
      expect(frames.filter((frame) => frame.topic.endsWith("/DDEATH/N/pump-001"))).toHaveLength(1);
    } finally {
      edge?.resume();
      await adapter.stop();
      await observer.client.endAsync(true);
      await broker.close();
    }
  }, 10000);
  test("stop finishes cleanup when its QoS1 death publication loses transport", async () => {
    const broker = await externalBroker();
    const stack = runtimeStack();
    const errors: Error[] = [];
    const adapter = new SparkplugAdapter({
      stateDirectory,
      getSnapshot: () => stack.graph.snapshot(),
      writeMember: (id, name, value) => stack.runtime.writeMember(id, name, value),
      onError: (error) => errors.push(error),
    });
    const observer = await observe(broker.url);
    let stopping: Promise<void> | undefined;
    try {
      await adapter.start({
        name: "sparkplug",
        enabled: true,
        embedded: false,
        external: broker.url,
        groupId: "G",
        edgeNodeId: "N",
      });
      const edge = [...broker.clients.values()].find((client) =>
        client.id.startsWith("miravo-sp-"),
      );
      if (!edge) throw new Error("Missing Edge Node socket");
      let held = false;
      let release: (() => void) | undefined;
      broker.broker.authorizePublish = (client, packet, done) => {
        if (client?.id.startsWith("miravo-sp-") && packet.topic.includes("/NDEATH/")) {
          held = true;
          release = () => done(null);
        } else done(null);
      };
      let settled = false;
      let stopError: unknown;
      stopping = adapter.stop().then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          stopError = error;
          settled = true;
        },
      );
      await until(() => held);
      edge.conn.destroy();
      release?.();
      await until(() => settled, 1000);
      expect(stopError).toBeUndefined();
      expect(errors.some((error) => error.message.includes("session closed"))).toBe(true);
      expect(adapter.getMetrics().connected).toBe(false);
      await until(() => ![...broker.clients.keys()].some((id) => id.startsWith("miravo-sp-")));
    } finally {
      await stopping;
      await adapter.stop();
      await observer.client.endAsync(true);
      await broker.close();
    }
  });
});
