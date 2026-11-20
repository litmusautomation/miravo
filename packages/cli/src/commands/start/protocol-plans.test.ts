import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { createEngine, type Engine } from "@miravo/core";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import type { PersistedState } from "@miravo/shared";
import { reconcileProtocolBootPlans, resolveProtocolBootPlans } from "./protocol-plans.ts";
import type { ProtocolOptionSource, StartOptions } from "./types.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-protocol-plans"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

const FACTORY = "plans-secret-restore";

async function writeSavedMqtt(secretPaths = [["username"], ["password"]]): Promise<void> {
  const state: PersistedState = {
    version: 4,
    savedAt: new Date().toISOString(),
    factoryName: FACTORY,
    models: [],
    assets: [],
    templates: [],
    adapters: [
      {
        name: "mqtt",
        enabled: true,
        config: { port: 1883 },
        secretPaths,
      },
    ],
  };
  await writeTmpFile(`${FACTORY}.json`, JSON.stringify(state));
}

async function bootWithSavedMqtt(input: {
  readonly options: StartOptions;
  readonly optionSources: Partial<Record<ProtocolOptionSource, string | undefined>>;
  readonly defaultConfig?: Record<string, unknown>;
  readonly secretPaths?: string[][];
}): Promise<{ readonly engine: Engine; readonly enabledConfigs: Record<string, unknown>[] }> {
  await writeSavedMqtt(input.secretPaths);
  const enabledConfigs: Record<string, unknown>[] = [];
  const engine: Engine = createEngine({
    factoryName: FACTORY,
    persistence: { enabled: true, stateDir: tmpDir },
    beforeRun: async ({
      restoredFromPersistence,
      persistedDisabledAdapters,
      failedAdapterRestores,
    }) => {
      await reconcileProtocolBootPlans(
        engine,
        resolveProtocolBootPlans({
          options: input.options,
          optionSources: input.optionSources,
          restoredFromPersistence,
          persistedDisabledAdapters,
          failedAdapterRestores,
        }),
      );
    },
  });
  engine.registerAvailableAdapter(
    "mqtt",
    async (config) => {
      enabledConfigs.push(config);
      return {
        endpoint: "mqtt://stub:1883",
        adapter: {
          name: "mqtt",
          start: async () => {},
          stop: async () => {},
          onTick: async () => {},
          getMetrics: () => ({
            connected: true,
            messagesPublished: 0,
            messagesAttempted: 0,
            messagesFiltered: 0,
            errorsCount: 0,
            lastPublishMs: 0,
          }),
        },
      };
    },
    // Username-only defaults: MIRAVO_MQTT_PASSWORD is absent.
    input.defaultConfig ?? { username: "plant-user", port: 1883 },
  );
  await engine.start();
  return { engine, enabledConfigs };
}

describe("boot reconciliation after a failed adapter restore", () => {
  test("does not enable MQTT from username-only defaults when its saved password is missing", async () => {
    const { engine, enabledConfigs } = await bootWithSavedMqtt({ options: {}, optionSources: {} });

    expect(enabledConfigs).toHaveLength(0);
    expect(engine.getAvailableAdapters().find((a) => a.name === "mqtt")?.enabled).toBe(false);
    await engine.stop();
    const saved = JSON.parse(await Bun.file(`${tmpDir}/${FACTORY}.json`).text()) as PersistedState;
    expect(saved.adapters.find((a) => a.name === "mqtt")).toMatchObject({
      enabled: true,
      secretPaths: [["username"], ["password"]],
    });
  });

  test("an explicit CLI protocol flag still enables it", async () => {
    const { engine, enabledConfigs } = await bootWithSavedMqtt({
      options: { mqttPort: 1884 },
      optionSources: { mqttPort: "cli" },
    });

    expect(enabledConfigs).toHaveLength(1);
    await engine.stop();
  });
});

test("an explicit CLI port replaces a successfully restored adapter configuration", async () => {
  const { engine, enabledConfigs } = await bootWithSavedMqtt({
    options: { mqttPort: 1884 },
    optionSources: { mqttPort: "cli" },
    defaultConfig: { port: 1884 },
    secretPaths: [],
  });
  try {
    expect(enabledConfigs.map((config) => config["port"])).toEqual([1883, 1884]);
    expect(
      engine.getAvailableAdapters().find((adapter) => adapter.name === "mqtt")?.config["port"],
    ).toBe(1884);
  } finally {
    await engine.stop();
  }
});

test("S7 template opt-in respects a persisted disable until a CLI override", () => {
  const input = {
    options: {},
    optionSources: {},
    restoredFromPersistence: true,
    persistedDisabledAdapters: new Set(["s7"]),
    templateProtocols: { s7: { host: "127.0.0.1", port: 1102 } },
  };
  expect(resolveProtocolBootPlans(input).find((plan) => plan.name === "s7")).toEqual({
    name: "s7",
    shouldEnable: false,
    overrideRestore: false,
  });
  expect(
    resolveProtocolBootPlans({
      ...input,
      options: { s7Port: 1202 },
      optionSources: { s7Port: "cli" },
    }).find((plan) => plan.name === "s7"),
  ).toEqual({
    name: "s7",
    shouldEnable: true,
    overrideRestore: true,
  });
  expect(
    resolveProtocolBootPlans({
      ...input,
      options: { s7: false },
      optionSources: { s7: "cli" },
    }).find((plan) => plan.name === "s7"),
  ).toEqual({
    name: "s7",
    shouldEnable: false,
    overrideRestore: true,
  });
});
