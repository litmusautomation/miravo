import { expect, test } from "bun:test";
import type { ProtocolAdapter } from "@miravo/shared";
import { createEngine } from "./engine.ts";

function setup(name = "sparkplug", overrides: Record<string, unknown> = {}) {
  const configs: Record<string, unknown>[] = [];
  const engine = createEngine({ factoryName: "connections", persistence: { enabled: false } });
  let stops = 0;
  let stop: () => Promise<void> = async () => {};
  let failure = false;
  engine.registerAvailableAdapter(
    name,
    async (config) => {
      configs.push(config);
      if (failure) throw new Error("Connection failed with SECRET password");
      const adapter: ProtocolAdapter = {
        name,
        start: async () => {},
        onTick: async () => {},
        stop: async () => {
          stops++;
          await stop();
        },
        getMetrics: () => ({
          connected: true,
          messagesPublished: 0,
          messagesAttempted: 0,
          messagesFiltered: 0,
          errorsCount: 0,
          lastPublishMs: 0,
        }),
      };
      return { adapter, endpoint: "mqtt://broker:1883" };
    },
    name === "mqtt" || name === "sparkplug"
      ? {
          embedded: false,
          external: "mqtt://broker:1883?token=SECRET",
          username: "user",
          password: "SECRET",
          groupId: "G",
          edgeNodeId: "N",
          primaryHostId: "H",
          ...overrides,
        }
      : { host: "127.0.0.1", port: 1502, ...overrides },
  );
  return {
    engine,
    configs,
    get stops() {
      return stops;
    },
    setStop(fn: () => Promise<void>) {
      stop = fn;
    },
    fail() {
      failure = true;
    },
  };
}

test("invalid connection edits and broker credential transfer leave the active session untouched", async () => {
  const ctx = setup();
  await ctx.engine.enableAdapter("sparkplug");
  for (const config of [
    { edgeNodeId: "invalid/node" },
    { external: "mqtt://other:1883" },
    { external: "mqtt://user:SECRET@other:1883", username: null, password: null },
    { password: "SECRET", username: null },
  ]) {
    const result = await ctx.engine.execute({
      type: "enableAdapter",
      adapter: "sparkplug",
      reconfigure: true,
      config,
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(ctx.stops).toBe(0);
    expect(ctx.configs).toHaveLength(1);
    expect(ctx.engine.getAvailableAdapters()[0]?.enabled).toBe(true);
  }
});

test("connection edits preserve secrets, clear optional fields and survive adapter toggles", async () => {
  const ctx = setup();
  await ctx.engine.enableAdapter("sparkplug");
  expect(
    (
      await ctx.engine.execute({
        type: "enableAdapter",
        adapter: "sparkplug",
        reconfigure: true,
        config: { edgeNodeId: "edited" },
      })
    ).success,
  ).toBe(true);
  expect(ctx.configs[1]?.["password"]).toBe("SECRET");
  expect(ctx.configs[1]?.["external"]).toBe("mqtt://broker:1883?token=SECRET");
  expect(ctx.engine.getAvailableAdapters()[0]?.config["credentialsConfigured"]).toBe(true);
  expect(
    (
      await ctx.engine.execute({
        type: "enableAdapter",
        adapter: "sparkplug",
        reconfigure: true,
        config: { embedded: true, primaryHostId: null },
      })
    ).success,
  ).toBe(true);
  await ctx.engine.disableAdapter("sparkplug");
  await ctx.engine.enableAdapter("sparkplug");
  expect(ctx.configs.at(-1)).toMatchObject({
    embedded: true,
    edgeNodeId: "edited",
    external: undefined,
    username: undefined,
    password: undefined,
    primaryHostId: undefined,
  });
  expect(ctx.engine.getAvailableAdapters()[0]?.config["credentialsConfigured"]).toBe(false);
  expect(JSON.stringify(ctx.engine.getAvailableAdapters())).not.toContain("SECRET");
});

test("reconnect retains the lifecycle lock across stop and reports start failure as disabled", async () => {
  const ctx = setup();
  await ctx.engine.enableAdapter("sparkplug");
  let release = () => {};
  const stopping = new Promise<void>((resolve) => {
    release = resolve;
  });
  ctx.setStop(() => stopping);
  const reconnect = ctx.engine.execute({
    type: "enableAdapter",
    adapter: "sparkplug",
    reconfigure: true,
    config: { edgeNodeId: "edited" },
  });
  expect(ctx.stops).toBe(1);
  expect((await ctx.engine.disableAdapter("sparkplug")).success).toBe(false);
  expect((await ctx.engine.enableAdapter("sparkplug", {}, true)).success).toBe(false);
  ctx.fail();
  release();
  const result = await reconnect;
  expect(result.success).toBe(false);
  expect(JSON.stringify(result)).not.toContain("SECRET");
  expect(ctx.engine.getAvailableAdapters()[0]).toMatchObject({ enabled: false, pending: false });
  expect(ctx.engine.getAvailableAdapters()[0]?.config["edgeNodeId"]).toBe("N");
});

test("stop failure refuses to start a replacement connection", async () => {
  const ctx = setup();
  await ctx.engine.enableAdapter("sparkplug");
  ctx.setStop(async () => {
    throw new Error("cannot stop");
  });
  const result = await ctx.engine.enableAdapter("sparkplug", { edgeNodeId: "edited" }, true);
  expect(result.success).toBe(false);
  expect((await ctx.engine.enableAdapter("sparkplug", {}, true)).success).toBe(false);
  expect(ctx.configs).toHaveLength(1);
  expect(ctx.engine.getAvailableAdapters()[0]).toMatchObject({ enabled: false, pending: false });
});

test("clearing inherited URL credentials removes userinfo while preserving URL query", async () => {
  const ctx = setup("sparkplug", {
    external: "mqtt://url-user:URL-SECRET@broker:1883/path?token=QUERY-SECRET",
    username: undefined,
    password: undefined,
  });
  await ctx.engine.enableAdapter("sparkplug");
  expect(ctx.engine.getAvailableAdapters()[0]?.config["credentialsConfigured"]).toBe(true);
  expect(
    (await ctx.engine.enableAdapter("sparkplug", { username: null, password: null }, true)).success,
  ).toBe(true);
  expect(ctx.configs.at(-1)?.["external"]).toBe("mqtt://broker:1883/path?token=QUERY-SECRET");
  expect(ctx.engine.getAvailableAdapters()[0]?.config["credentialsConfigured"]).toBe(false);
});

test.each(["opcua", "modbus", "s7"])(
  "%s edits validate before stopping and retain only successful settings",
  async (name) => {
    const ctx = setup(
      name,
      name === "opcua" ? { factoryName: "factory" } : name === "s7" ? { mappingId: "stable" } : {},
    );
    await ctx.engine.enableAdapter(name);
    for (const patch of [
      { port: 65536 },
      { host: " " },
      { unknown: true },
      { factoryName: "other" },
      { mappingId: "other" },
    ]) {
      expect((await ctx.engine.enableAdapter(name, patch, true)).success).toBe(false);
      expect(ctx.stops).toBe(0);
      expect(ctx.engine.getAvailableAdapters()[0]?.enabled).toBe(true);
    }
    expect((await ctx.engine.enableAdapter(name, { port: 2502 }, true)).success).toBe(true);
    expect(ctx.engine.getAvailableAdapters()[0]?.config["port"]).toBe(2502);
    await ctx.engine.disableAdapter(name);
    expect((await ctx.engine.enableAdapter(name)).success).toBe(true);
    expect(ctx.configs.at(-1)?.["port"]).toBe(2502);
    ctx.fail();
    expect((await ctx.engine.enableAdapter(name, { port: 3502 }, true)).success).toBe(false);
    expect(ctx.engine.getAvailableAdapters()[0]).toMatchObject({
      enabled: false,
      config: { port: 2502 },
    });
    await ctx.engine.stop();
  },
);

test.each(["mqtt", "sparkplug"])(
  "%s rejects an empty embedded bind address without stopping the current session",
  async (name) => {
    const ctx = setup(name);
    await ctx.engine.enableAdapter(name);
    expect(
      (await ctx.engine.enableAdapter(name, { embedded: true, host: " " }, true)).success,
    ).toBe(false);
    expect(ctx.stops).toBe(0);
    expect(ctx.engine.getAvailableAdapters()[0]?.enabled).toBe(true);
    await ctx.engine.stop();
  },
);

test.each(["mqtt", "sparkplug"])(
  "%s rejects stale credentials after a hidden broker query change",
  async (name) => {
    const ctx = setup(name, {
      external: "wss://broker/mqtt?tenant=A",
      username: undefined,
      password: undefined,
    });
    await ctx.engine.enableAdapter(name, {}, true);
    const before = ctx.engine.getAvailableAdapters()[0];
    expect(
      (await ctx.engine.enableAdapter(name, { external: "wss://broker/mqtt?tenant=B" }, true))
        .success,
    ).toBe(true);
    const after = ctx.engine.getAvailableAdapters()[0];
    expect(after?.config).toEqual(before?.config);
    expect(after?.configRevision).not.toBe(before?.configRevision);
    expect(
      (
        await ctx.engine.enableAdapter(
          name,
          {
            expectedRevision: before?.configRevision,
            username: "old-user",
            password: "OLD-SECRET",
          },
          true,
        )
      ).success,
    ).toBe(false);
    expect(ctx.stops).toBe(1);
    expect(ctx.configs).toHaveLength(2);
    expect(ctx.engine.getAvailableAdapters()[0]?.enabled).toBe(true);
    expect(
      (
        await ctx.engine.enableAdapter(
          name,
          {
            expectedRevision: after?.configRevision,
            username: "current-user",
            password: "CURRENT-SECRET",
          },
          true,
        )
      ).success,
    ).toBe(true);
    expect(ctx.configs.at(-1)).toMatchObject({
      external: "wss://broker/mqtt?tenant=B",
      username: "current-user",
    });
    await ctx.engine.stop();
  },
);
