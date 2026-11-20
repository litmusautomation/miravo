import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type CommandResult,
  MiravoError,
  type PersistedAsset,
  type PersistedState,
  type ProtocolAdapter,
} from "@miravo/shared";
import { createEngine } from "./engine.ts";
import { createStatePersistence } from "./state-persistence.ts";
import { type TemplateLoaderFn, TemplateRegistry } from "./template-registry.ts";
import {
  createBareSchedulerStack,
  createPumpModel,
  createTestTemplateLoader,
  type TestTemplateFile,
} from "./test-fixtures.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-state-persistence"),
);

afterEach(async () => {
  await cleanupTmpDir();
});

function createPersistedState(
  factoryName: string,
  overrides?: Partial<PersistedState>,
): PersistedState {
  return {
    version: 4,
    savedAt: new Date().toISOString(),
    factoryName: factoryName,
    models: [],
    assets: [],
    templates: [],
    adapters: [],
    ...overrides,
  };
}

async function writeStateFile(factoryName: string, state: PersistedState): Promise<string> {
  return writeTmpFile(`${factoryName}.json`, JSON.stringify(state, null, 2));
}

async function hashEntryBody(body: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function writeTemplateEntry(
  name: string,
  body: string,
): Promise<{ readonly path: string; readonly entryHash: string }> {
  return {
    path: await writeTmpFile(name, body),
    entryHash: await hashEntryBody(body),
  };
}

async function writeTemplateFile(
  name: string,
  spec: TestTemplateFile,
): Promise<{ readonly path: string; readonly entryHash: string }> {
  return writeTemplateEntry(name, JSON.stringify(spec));
}

function persistedPump(id: string, templateId: string | undefined, rpm: number): PersistedAsset {
  return {
    id,
    model: "pump",
    browsePath: ["area", "line", id],
    parameters: { rated_rpm: rpm },
    lifecycleStage: "normal",
    operatingHours: 100,
    activeFaults: [],
    observationState: {},
    faultState: {},
    ...(templateId !== undefined ? { templateId } : {}),
  };
}

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  failureMessage: string,
): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await Bun.sleep(10);
  }
  throw new Error(failureMessage);
}

const CAVITATION_FAULT = {
  name: "cavitation",
  trigger: { rate_per_hour: 1e9, condition: "rpm > 0" },
  effects: {
    rpm: { spike: 3, duration_s: 5 },
  },
} as const;

describe("state persistence", () => {
  test("start() writes the boot snapshot even before later mutations occur", async () => {
    const factoryName = "persist-boot-snapshot";
    const stateFilePath = `${tmpDir}/${factoryName}.json`;
    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel());
    engine.runtime.spawn("pump", 1);

    await engine.start();

    await waitFor(
      async () => Bun.file(stateFilePath).exists(),
      "Timed out waiting for the boot snapshot to be written.",
    );

    const persisted = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
    expect(persisted.assets).toHaveLength(1);
    expect(persisted.assets[0]?.id).toBe("pump-001");

    await engine.stop();
  });

  test("stop() after a failed start writes no snapshot", async () => {
    const factoryName = "persist-failed-start";
    const stateFilePath = `${tmpDir}/${factoryName}.json`;
    let engine!: ReturnType<typeof createEngine>;
    engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
      beforeRun: async () => {
        engine.runtime.spawn("pump", 1);
        await Bun.sleep(250);
        throw new MiravoError("Port 1883 is already in use.", "Pick another port.");
      },
    });
    engine.runtime.registerModel(createPumpModel());

    await expect(engine.start()).rejects.toThrow("Port 1883 is already in use.");
    await engine.stop("boot error");

    expect(await Bun.file(stateFilePath).exists()).toBe(false);
  });

  test("start() treats the persisted snapshot as authoritative for standalone assets", async () => {
    const factoryName = "persist-authoritative";
    await writeStateFile(factoryName, createPersistedState(factoryName));

    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel());
    engine.runtime.spawn("pump", 1);

    await engine.start();

    expect(engine.getState().assets).toHaveLength(0);

    await engine.stop();
  });

  test("restore preserves asset identity, browse path, lifecycle state, and active faults", async () => {
    const factoryName = "persist-asset-state";
    await writeStateFile(
      factoryName,
      createPersistedState(factoryName, {
        assets: [
          {
            id: "pump-005",
            model: "pump",
            browsePath: ["area-a", "line-1", "pump-005"],
            parameters: { rated_rpm: 1800 },
            lifecycleStage: "normal",
            operatingHours: 5_000,
            activeFaults: ["cavitation"],
            observationState: {},
            faultState: {
              cavitation: {
                remaining: 0,
                pendingSample: false,
                elapsed: 10,
                recovering: false,
                recoveryElapsed: 0,
                recoverySeconds: 0,
              },
            },
          },
        ],
      }),
    );

    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel({ faults: [CAVITATION_FAULT] }));

    await engine.start();

    expect(engine.getState().assets).toEqual([
      {
        id: "pump-005",
        model: "pump",
        browsePath: ["area-a", "line-1", "pump-005"],
        lifecycleStage: "normal",
        operatingHours: 5_000,
        activeFaults: ["cavitation"],
        isQuarantined: false,
      },
    ]);

    await engine.stop();
  });

  test("malformed snapshots warn and start fresh instead of rejecting start()", async () => {
    const factoryName = "persist-malformed";
    const corruptFilePath = `${tmpDir}/${factoryName}.json.corrupt`;
    await writeTmpFile(
      `${factoryName}.json`,
      JSON.stringify({
        version: 4,
        savedAt: new Date().toISOString(),
        factoryName: factoryName,
        models: [],
        assets: {},
        templates: [],
      }),
    );

    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel());
    engine.runtime.spawn("pump", 1);

    const warnings: string[] = [];
    engine.bus.on("engine:warn", (evt) => warnings.push(evt.context));

    await expect(engine.start()).resolves.toBeUndefined();
    expect(warnings).toContain("persistence:load");
    expect(engine.getState().assets).toHaveLength(1);
    expect(await Bun.file(corruptFilePath).exists()).toBe(true);

    await engine.stop();
  });

  for (const staleVersion of [1, 2, 3]) {
    test(`version ${staleVersion} snapshots are quarantined and the factory starts fresh`, async () => {
      const factoryName = `persist-stale-version-${staleVersion}`;
      const corruptFilePath = `${tmpDir}/${factoryName}.json.corrupt`;
      await writeTmpFile(
        `${factoryName}.json`,
        JSON.stringify({
          version: staleVersion,
          savedAt: new Date().toISOString(),
          factoryName: factoryName,
          models: [],
          assets: [],
          templateRuns: [],
          adapters: [],
        }),
      );

      const engine = createEngine({
        factoryName: factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
      });
      engine.runtime.registerModel(createPumpModel());
      engine.runtime.spawn("pump", 1);

      const warnings: string[] = [];
      engine.bus.on("engine:warn", (evt) => warnings.push(evt.message));

      await expect(engine.start()).resolves.toBeUndefined();
      expect(
        warnings.some(
          (message) =>
            message.includes(`is version ${staleVersion}`) && message.includes("expected 4"),
        ),
      ).toBe(true);
      expect(engine.getState().assets).toHaveLength(1);
      expect(await Bun.file(corruptFilePath).exists()).toBe(true);

      await engine.stop();
    });
  }

  test("resetFactory persists the empty factory and it stays empty after a restart", async () => {
    const factoryName = "persist-reset-empty";
    const stateFilePath = `${tmpDir}/${factoryName}.json`;
    const plant = await writeTemplateFile("plant.json", {
      id: "plant",
      name: "Plant",
      assets: [{ model: "pump", count: 2 }],
    });
    const boot = async () => {
      const engine = createEngine({
        factoryName: factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
      });
      engine.runtime.registerModel(createPumpModel());
      engine.setTemplateLoader(createTestTemplateLoader());
      return engine;
    };

    const first = await boot();
    expect((await first.execute({ type: "loadTemplate", templatePath: plant.path })).success).toBe(
      true,
    );
    await first.start();
    first.runtime.spawn("pump", 1);
    expect(first.runtime.getAssetCount()).toBe(3);

    const result = await first.execute({ type: "resetFactory" });

    expect(result.success).toBe(true);
    const persisted = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
    expect(persisted.assets).toEqual([]);
    expect(persisted.templates).toEqual([]);
    await first.stop();

    const second = await boot();
    await second.start();
    for (let i = 0; i < 3; i++) second.scheduler.tick();
    expect(second.runtime.getAssetCount()).toBe(0);
    expect(second.getLoadedTemplates()).toEqual([]);
    await second.stop();
  });

  test("restore re-enables persisted adapters with their saved config", async () => {
    const factoryName = "persist-adapters";
    await writeStateFile(
      factoryName,
      createPersistedState(factoryName, {
        adapters: [
          {
            name: "modbus",
            enabled: true,
            config: { port: 1883, host: "10.0.0.1" },
          },
        ],
      }),
    );

    const restoredConfigs: Array<Record<string, unknown>> = [];
    let stopCount = 0;
    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.registerAvailableAdapter(
      "modbus",
      async (config) => {
        restoredConfigs.push(config);
        return {
          endpoint: "stub://local",
          adapter: {
            name: "modbus",
            start: async () => {},
            stop: async () => {
              stopCount++;
            },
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
      {},
    );

    const preStartResult = await engine.enableAdapter("modbus", { port: 1777, host: "boot" });
    expect(preStartResult.success).toBe(true);

    const warnings: string[] = [];
    engine.bus.on("engine:warn", (evt) => warnings.push(evt.message));

    await engine.start();

    expect(warnings).not.toContain(
      'Failed to restore adapter "modbus": Adapter "modbus" is already enabled.',
    );
    expect(restoredConfigs).toHaveLength(2);
    expect(stopCount).toBe(1);
    expect(restoredConfigs[1]).toMatchObject({
      name: "modbus",
      enabled: true,
      port: 1883,
      host: "10.0.0.1",
    });
    expect(engine.getAvailableAdapters()).toEqual([
      {
        configRevision: expect.any(String),
        name: "modbus",
        enabled: true,
        pending: false,
        endpoint: "stub://local",
        config: { name: "modbus", enabled: true, port: 1883, host: "10.0.0.1" },
      },
    ]);

    await engine.stop();
  });

  describe("adapter secrets", () => {
    const defaultSecret = "env-pw";
    const legacySecret = "legacy-pw";

    function createSecretEngine(
      factoryName: string,
      restoredConfigs: Array<Record<string, unknown>>,
      defaultConfig: Record<string, unknown> = { password: defaultSecret },
    ) {
      const engine = createEngine({
        factoryName: factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
      });
      engine.registerAvailableAdapter(
        "mqtt",
        async (config) => {
          restoredConfigs.push(config);
          return {
            endpoint: "stub://local",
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
        defaultConfig,
      );
      return engine;
    }

    test("restore uses the current default password, not a persisted one", async () => {
      const factoryName = "persist-secret-restore";
      await writeStateFile(
        factoryName,
        createPersistedState(factoryName, {
          adapters: [
            {
              name: "mqtt",
              enabled: true,
              config: { username: "plant-user", password: legacySecret, port: 1883 },
            },
          ],
        }),
      );

      const configs: Array<Record<string, unknown>> = [];
      const engine = createSecretEngine(factoryName, configs, {
        username: "plant-user",
        password: defaultSecret,
      });
      await engine.start();

      expect(configs).toHaveLength(1);
      expect(configs[0]).toMatchObject({
        username: "plant-user",
        password: defaultSecret,
        port: 1883,
      });

      await engine.stop();
    });

    test("restore refuses an adapter whose saved secret is missing, and uses the current one when present", async () => {
      const factoryName = "persist-secret-missing";
      const saved = createPersistedState(factoryName, {
        adapters: [
          {
            name: "mqtt",
            enabled: true,
            config: { username: "plant-user", embedded: false },
            secretPaths: [["password"]],
          },
        ],
      });
      await writeStateFile(factoryName, saved);

      const missingConfigs: Array<Record<string, unknown>> = [];
      const missing = createSecretEngine(factoryName, missingConfigs, { embedded: false });
      const warnings: string[] = [];
      missing.bus.on("engine:warn", (evt) => warnings.push(evt.message));
      await missing.start();
      expect(missingConfigs).toHaveLength(0);
      expect(missing.getAvailableAdapters().find((a) => a.name === "mqtt")?.enabled).toBe(false);
      expect(
        warnings.some((w) => w.includes('"mqtt"') && w.includes("needs username, password")),
      ).toBe(true);
      await missing.stop();

      const presentConfigs: Array<Record<string, unknown>> = [];
      const present = createSecretEngine(factoryName, presentConfigs, {
        username: "plant-user",
        password: defaultSecret,
      });
      await present.start();
      expect(presentConfigs).toHaveLength(1);
      expect(presentConfigs[0]).toMatchObject({
        username: "plant-user",
        password: defaultSecret,
      });
      await present.stop();
    });

    test("resetFactory forgets a failed adapter restore", async () => {
      const factoryName = "persist-secret-reset-unrestored";
      const stateFilePath = `${tmpDir}/${factoryName}.json`;
      await writeStateFile(
        factoryName,
        createPersistedState(factoryName, {
          adapters: [
            {
              name: "mqtt",
              enabled: true,
              config: { embedded: false },
              secretPaths: [["password"]],
            },
          ],
        }),
      );
      const engine = createSecretEngine(factoryName, [], { embedded: false });
      await engine.start();

      const result = await engine.execute({ type: "resetFactory" });
      expect(result.success).toBe(true);
      await engine.stop();

      const saved = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
      expect(saved.adapters.find((a) => a.name === "mqtt")?.enabled).toBe(false);
    });

    test("beforeRun is told which adapters failed to restore", async () => {
      const factoryName = "persist-secret-before-run";
      await writeStateFile(
        factoryName,
        createPersistedState(factoryName, {
          adapters: [
            {
              name: "mqtt",
              enabled: true,
              config: { embedded: false },
              secretPaths: [["password"]],
            },
          ],
        }),
      );
      const seen: Array<ReadonlySet<string>> = [];
      const engine = createEngine({
        factoryName: factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
        beforeRun: ({ failedAdapterRestores }) => {
          seen.push(failedAdapterRestores);
        },
      });
      engine.registerAvailableAdapter(
        "mqtt",
        async () => {
          throw new Error("must not be enabled");
        },
        { embedded: false },
      );
      await engine.start();

      expect(seen).toHaveLength(1);
      expect([...(seen[0] ?? [])]).toEqual(["mqtt"]);
      await engine.stop();
    });

    test("an explicit disable clears a failed restore from the saved state", async () => {
      const factoryName = "persist-secret-disable-unrestored";
      const stateFilePath = `${tmpDir}/${factoryName}.json`;
      await writeStateFile(
        factoryName,
        createPersistedState(factoryName, {
          adapters: [
            {
              name: "mqtt",
              enabled: true,
              config: { embedded: false },
              secretPaths: [["password"]],
            },
          ],
        }),
      );
      const engine = createSecretEngine(factoryName, [], { embedded: false });
      await engine.start();
      await engine.disableAdapter("mqtt");

      await waitFor(async () => {
        const saved = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
        return saved.adapters.find((a) => a.name === "mqtt")?.enabled === false;
      }, "Timed out waiting for the disable to be persisted.");
      await engine.stop();
    });
  });

  describe("per-template restore", () => {
    const PLANT = { id: "plant", name: "Plant", assets: [{ model: "pump", count: 2 }] };

    async function bootWithSnapshot(
      factoryName: string,
      state: Partial<PersistedState>,
      preload: readonly string[] = [],
      loader: TemplateLoaderFn = createTestTemplateLoader(),
      warnings: string[] = [],
    ) {
      await writeStateFile(factoryName, createPersistedState(factoryName, state));
      const engine = createEngine({
        factoryName: factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
      });
      engine.runtime.registerModel(createPumpModel());
      engine.setTemplateLoader(loader);
      for (const path of preload) {
        expect((await engine.execute({ type: "loadTemplate", templatePath: path })).success).toBe(
          true,
        );
      }
      engine.bus.on("engine:warn", (evt) => warnings.push(evt.message));
      const discarded: Array<{ templateId: string; reason: string; loadedAs?: string }> = [];
      engine.bus.on("engine:template-state-discarded", (evt) =>
        discarded.push({
          templateId: evt.templateId,
          reason: evt.reason,
          ...(evt.loadedAs === undefined ? {} : { loadedAs: evt.loadedAs }),
        }),
      );
      await engine.start();
      for (let i = 0; i < 3; i++) engine.scheduler.tick();
      return { engine, discarded };
    }

    test("a boot template that generates a saved standalone id is not loaded and the saved asset survives", async () => {
      const extra = await writeTemplateFile("extra.json", {
        id: "extra",
        name: "Extra",
        assets: [{ model: "pump", count: 1 }],
      });
      const { engine } = await bootWithSnapshot(
        "boot-template-collision",
        { assets: [persistedPump("extra-pump-001", undefined, 4321)] },
        [extra.path],
      );

      const survivor = engine.runtime.getAssets().get("extra-pump-001");
      expect(survivor?.templateId).toBeUndefined();
      expect(survivor?.parameters["rated_rpm"]).toBe(4321);
      expect(engine.getLoadedTemplates()).toEqual([]);
      expect(engine.runtime.getAssetCount()).toBe(1);
      await engine.stop();
    });

    test("a boot template that defines an id a saved template owns is not loaded and the saved template restores", async () => {
      const factoryName = "boot-template-claims-saved-template-id";
      const warnings: string[] = [];
      const saved = await writeTemplateFile("saved.json", {
        id: "saved",
        name: "Saved",
        assets: [{ model: "pump", count: 1, assetName: "shared-pump" }],
      });
      const boot = await writeTemplateFile("boot.json", {
        id: "boot",
        name: "Boot",
        assets: [{ model: "pump", count: 1, assetName: "shared-pump" }],
      });
      const { engine } = await bootWithSnapshot(
        factoryName,
        {
          assets: [persistedPump("shared-pump", "saved", 7777)],
          templates: [
            {
              templateId: "saved",
              templateName: "Saved",
              templatePath: saved.path,
              entryHash: saved.entryHash,
              idFloors: {},
            },
          ],
        },
        [boot.path],
        createTestTemplateLoader(),
        warnings,
      );

      expect(engine.getLoadedTemplates().map((t) => t.templateId)).toEqual(["saved"]);
      expect(engine.runtime.getAssets().get("shared-pump")?.templateId).toBe("saved");
      expect(engine.runtime.getAssets().get("shared-pump")?.parameters["rated_rpm"]).toBe(7777);
      expect(warnings.some((w) => w.includes('"boot"') && w.includes('"shared-pump"'))).toBe(true);
      await engine.stop();
    });

    test("a boot template that defines an id a saved template removed is not loaded and the saved template restores", async () => {
      const factoryName = "boot-template-claims-removed-saved-id";
      const warnings: string[] = [];
      const saved = await writeTemplateFile("saved.json", {
        id: "saved",
        name: "Saved",
        assets: [
          { model: "pump", count: 1, assetName: "removed-pump" },
          { model: "pump", count: 1, assetName: "kept-pump" },
        ],
      });
      const boot = await writeTemplateFile("boot.json", {
        id: "boot",
        name: "Boot",
        assets: [{ model: "pump", count: 1, assetName: "removed-pump" }],
      });
      const { engine } = await bootWithSnapshot(
        factoryName,
        {
          assets: [persistedPump("kept-pump", "saved", 4242)],
          templates: [
            {
              templateId: "saved",
              templateName: "Saved",
              templatePath: saved.path,
              entryHash: saved.entryHash,
              idFloors: {},
            },
          ],
        },
        [boot.path],
        createTestTemplateLoader(),
        warnings,
      );

      expect(engine.getLoadedTemplates().map((t) => t.templateId)).toEqual(["saved"]);
      expect([...engine.runtime.getAssets().keys()]).toEqual(["kept-pump"]);
      expect(engine.runtime.getAssets().get("kept-pump")?.parameters["rated_rpm"]).toBe(4242);
      expect(warnings.some((w) => w.includes('"boot"') && w.includes('"removed-pump"'))).toBe(true);
      await engine.stop();
    });

    test("a reset issued while startup restores waits and clears the restored factory", async () => {
      const factoryName = "restore-reset-race";
      const plant = await writeTemplateFile("plant.json", PLANT);
      await writeStateFile(
        factoryName,
        createPersistedState(factoryName, {
          assets: [persistedPump("plant-pump-001", "plant", 1111)],
          templates: [
            {
              templateId: "plant",
              templateName: "Plant",
              templatePath: plant.path,
              entryHash: plant.entryHash,
              idFloors: { "plant-pump": 0 },
            },
          ],
          adapters: [{ name: "modbus", enabled: true, config: {} }],
        }),
      );
      const engine = createEngine({
        factoryName,
        persistence: { enabled: true, stateDir: tmpDir },
      });
      engine.runtime.registerModel(createPumpModel());
      engine.setTemplateLoader(createTestTemplateLoader());
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      engine.registerAvailableAdapter(
        "modbus",
        async () => {
          await gate;
          throw new Error("held");
        },
        {},
      );

      const starting = engine.start();
      const reset = engine.execute({ type: "resetFactory" });
      release();
      await starting;
      expect((await reset).success).toBe(true);

      expect(engine.getLoadedTemplates()).toEqual([]);
      expect(engine.runtime.getAssetCount()).toBe(0);
      await engine.stop();
      const saved = JSON.parse(
        await Bun.file(`${tmpDir}/${factoryName}.json`).text(),
      ) as PersistedState;
      expect(saved.templates).toEqual([]);
      expect(saved.assets).toEqual([]);
    });

    for (const preload of [false, true]) {
      test(`a template keeps its ids after a standalone spawn took its prefix first (boot -t: ${preload})`, async () => {
        const factoryName = `restore-shared-prefix-${preload}`;
        const plant = await writeTemplateFile("plant.json", PLANT);
        const first = createEngine({
          factoryName,
          persistence: { enabled: true, stateDir: tmpDir },
        });
        first.runtime.registerModel(createPumpModel());
        first.setTemplateLoader(createTestTemplateLoader());
        await first.start();
        const spawn = {
          type: "spawn",
          model: "pump",
          count: 1,
          assetPrefix: "plant-pump",
        } as const;
        expect((await first.execute(spawn)).success).toBe(true);
        expect(
          (await first.execute({ type: "loadTemplate", templatePath: plant.path })).success,
        ).toBe(true);
        expect(first.getLoadedTemplates()[0]?.assetIds).toEqual([
          "plant-pump-002",
          "plant-pump-003",
        ]);
        await first.stop();

        const second = createEngine({
          factoryName,
          persistence: { enabled: true, stateDir: tmpDir },
        });
        second.runtime.registerModel(createPumpModel());
        second.setTemplateLoader(createTestTemplateLoader());
        if (preload) {
          await second.execute({ type: "loadTemplate", templatePath: plant.path });
        }
        await second.start();

        const owners = [...second.runtime.getAssets()].map(([id, node]) => [id, node.templateId]);
        expect(owners.sort()).toEqual([
          ["plant-pump-001", undefined],
          ["plant-pump-002", "plant"],
          ["plant-pump-003", "plant"],
        ]);
        await second.stop();
      });
    }

    const failedStarts = [
      {
        name: "a reset issued while a failing startup restores deletes the snapshot",
        phase: "restore",
        awaitStart: false,
      },
      {
        name: "a reset after a failed startup settled deletes the snapshot",
        phase: "restore",
        awaitStart: true,
      },
      {
        name: "a reset issued while a startup fails after saving began keeps the saved empty factory",
        phase: "started",
        awaitStart: false,
      },
    ] as const;
    for (const { name, phase, awaitStart } of failedStarts) {
      test(name, async () => {
        const factoryName = `restore-reset-failed-${phase}-${awaitStart}`;
        const plant = await writeTemplateFile("plant.json", PLANT);
        const state = createPersistedState(factoryName, {
          assets: [persistedPump("plant-pump-001", "plant", 1111)],
          templates: [
            {
              templateId: "plant",
              templateName: "Plant",
              templatePath: plant.path,
              entryHash: plant.entryHash,
              idFloors: { "plant-pump": 0 },
            },
          ],
        });
        await writeStateFile(factoryName, state);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const engine = createEngine({
          factoryName,
          persistence: { enabled: true, stateDir: tmpDir },
          beforeRun: async () => {
            await gate;
            if (phase === "restore") throw new Error("boot failed");
          },
        });
        engine.runtime.registerModel(createPumpModel());
        engine.setTemplateLoader(createTestTemplateLoader());
        engine.bus.on("engine:started", () => {
          throw new Error("boot failed");
        });

        const starting = engine.start();
        release();
        let reset: Promise<CommandResult> | undefined;
        if (!awaitStart) reset = engine.execute({ type: "resetFactory" });
        await expect(starting).rejects.toThrow("boot failed");
        reset ??= engine.execute({ type: "resetFactory" });
        expect((await reset).success).toBe(true);

        const file = Bun.file(`${tmpDir}/${factoryName}.json`);
        if (phase === "restore") {
          expect(await file.exists()).toBe(false);
        } else {
          const saved = JSON.parse(await file.text()) as PersistedState;
          expect(saved.templates).toEqual([]);
          expect(saved.assets).toEqual([]);
        }
        await engine.stop();
      });
    }

    test("a missing template file drops its saved state with a not-found notice", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const { engine, discarded } = await bootWithSnapshot("restore-missing", {
        assets: [
          persistedPump("plant-pump-001", "plant", 1111),
          persistedPump("gone-pump-001", "gone", 5555),
        ],
        templates: [
          {
            templateId: "plant",
            templateName: "Plant",
            templatePath: plant.path,
            entryHash: plant.entryHash,
            idFloors: { "plant-pump": 0 },
          },
          {
            templateId: "gone",
            templateName: "Gone",
            templatePath: `${tmpDir}/gone.json`,
            entryHash: await hashEntryBody("gone"),
            idFloors: { "gone-pump": 0 },
          },
        ],
      });

      expect(discarded).toEqual([{ templateId: "gone", reason: "not-found" }]);
      expect(engine.getLoadedTemplates().map((t) => t.templateId)).toEqual(["plant"]);
      expect(engine.runtime.hasAsset("gone-pump-001")).toBe(false);
      await engine.stop();
    });

    test("a saved template id the file no longer resolves to is discarded with a notice", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const { engine, discarded } = await bootWithSnapshot("restore-id-changed", {
        assets: [persistedPump("old-pump-001", "old", 7777)],
        templates: [
          {
            templateId: "old",
            templateName: "Plant",
            templatePath: plant.path,
            entryHash: plant.entryHash,
            idFloors: { "old-pump": 0 },
          },
        ],
      });

      expect(discarded).toEqual([{ templateId: "old", reason: "changed", loadedAs: "plant" }]);
      expect(engine.getLoadedTemplates().map((t) => t.templateId)).toEqual(["plant"]);
      expect(engine.runtime.hasAsset("old-pump-001")).toBe(false);
      await engine.stop();
    });

    test("a boot template that took the saved path under a new id discards the old state with a notice", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const { engine, discarded } = await bootWithSnapshot(
        "restore-id-changed-preloaded",
        {
          assets: [persistedPump("old-pump-001", "old", 7777)],
          templates: [
            {
              templateId: "old",
              templateName: "Plant",
              templatePath: plant.path,
              entryHash: plant.entryHash,
              idFloors: { "old-pump": 0 },
            },
          ],
        },
        [plant.path],
      );

      expect(discarded).toEqual([{ templateId: "old", reason: "changed", loadedAs: "plant" }]);
      expect(engine.getLoadedTemplates().map((t) => t.templateId)).toEqual(["plant"]);
      expect(engine.runtime.hasAsset("old-pump-001")).toBe(false);
      await engine.stop();
    });

    test("a saved template does not restore onto another file reloaded under its id", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const copy = await writeTemplateFile("plant-copy.json", PLANT);
      const { engine, discarded } = await bootWithSnapshot("restore-id-taken", {
        assets: [persistedPump("plant-pump-001", "plant", 1111)],
        templates: [
          {
            templateId: "old",
            templateName: "Plant",
            templatePath: plant.path,
            entryHash: plant.entryHash,
            idFloors: { "old-pump": 0 },
          },
          {
            templateId: "plant",
            templateName: "Plant",
            templatePath: copy.path,
            entryHash: copy.entryHash,
            idFloors: { "plant-pump": 0 },
          },
        ],
      });

      expect(discarded).toEqual([
        { templateId: "old", reason: "changed", loadedAs: "plant" },
        { templateId: "plant", reason: "changed" },
      ]);
      expect(engine.getLoadedTemplates().map((t) => t.templatePath)).toEqual([plant.path]);
      expect(engine.runtime.getAsset("plant-pump-001")?.operatingHours).toBeLessThan(1);
      await engine.stop();
    });

    test("a file read that differs from the matched hash discards the saved state", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const base = createTestTemplateLoader();
      const racing: TemplateLoaderFn = (path, runtime, loaded) => ({
        ...base(path, runtime, loaded),
        entryHash: "hash-of-a-newer-file",
      });
      const { engine, discarded } = await bootWithSnapshot(
        "restore-hash-race",
        {
          assets: [persistedPump("plant-pump-001", "plant", 4242)],
          templates: [
            {
              templateId: "plant",
              templateName: "Plant",
              templatePath: plant.path,
              entryHash: plant.entryHash,
              idFloors: { "plant-pump": 0 },
            },
          ],
        },
        [],
        racing,
      );

      expect(discarded).toEqual([{ templateId: "plant", reason: "changed" }]);
      expect(engine.runtime.getAsset("plant-pump-001")?.operatingHours).toBeLessThan(1);
      await engine.stop();
    });

    test("an empty snapshot keeps the template a boot -t loaded fresh", async () => {
      const plant = await writeTemplateFile("plant.json", PLANT);
      const { engine, discarded } = await bootWithSnapshot("restore-empty-snapshot", {}, [
        plant.path,
      ]);

      expect(discarded).toEqual([]);
      expect(engine.getLoadedTemplates().map((t) => [t.templateId, t.assetIds])).toEqual([
        ["plant", ["plant-pump-001", "plant-pump-002"]],
      ]);
      await engine.stop();
    });
  });

  test("start() fails closed when a pre-enabled adapter cannot stop cleanly before restore", async () => {
    const factoryName = "persist-unsafe-adapter-reconcile";
    await writeStateFile(factoryName, createPersistedState(factoryName));

    const engine = createEngine({
      factoryName: factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.registerAvailableAdapter(
      "fail-stop",
      async () => {
        const adapter: ProtocolAdapter = {
          name: "fail-stop",
          async start() {},
          async stop() {
            throw new Error("stop failed");
          },
          async onTick() {},
          getMetrics: () => ({
            connected: true,
            messagesPublished: 0,
            messagesAttempted: 0,
            messagesFiltered: 0,
            errorsCount: 0,
            lastPublishMs: 0,
          }),
        };
        return {
          adapter,
          endpoint: "fail-stop://local",
        };
      },
      { port: 1999 },
    );

    const preStartResult = await engine.enableAdapter("fail-stop");
    expect(preStartResult.success).toBe(true);

    let thrown: unknown;
    try {
      await engine.start();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(MiravoError);
    expect(engine.getAvailableAdapters()).toEqual([
      {
        configRevision: expect.any(String),
        name: "fail-stop",
        enabled: false,
        pending: false,
        config: {},
      },
    ]);

    await engine.stop();
  });

  test("resetFactory fails and names the snapshot path when the empty state cannot be saved", async () => {
    const factoryName = "persist-reset-write-failure";
    const stateFilePath = `${tmpDir}/${factoryName}.json`;
    const engine = createEngine({
      factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel());
    await engine.start();
    engine.runtime.spawn("pump", 2);
    await waitFor(async () => (await Bun.file(stateFilePath).text()).includes("pump-002"), "save");
    await mkdir(`${stateFilePath}.tmp`, { recursive: true });

    const result = await engine.execute({ type: "resetFactory" });

    expect(result.success).toBe(false);
    expect(result.message).toContain(stateFilePath);
    expect(result.error).toContain("writable");
    const persisted = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
    expect(persisted.assets).toHaveLength(2);
    await rm(`${stateFilePath}.tmp`, { recursive: true });
    await engine.stop();
  });

  test("a stop that disables saving during a reset flush keeps the saved reset state", async () => {
    const factoryName = "persist-reset-stop-race";
    const stateFilePath = `${tmpDir}/${factoryName}.json`;
    const engine = createEngine({
      factoryName,
      persistence: { enabled: true, stateDir: tmpDir },
    });
    engine.runtime.registerModel(createPumpModel());
    const gate = Promise.withResolvers<void>();
    engine.registerAdapter({
      name: "slow-stop",
      async start() {},
      async stop() {
        await gate.promise;
      },
      async onTick() {},
      getMetrics: () => ({
        connected: true,
        messagesPublished: 0,
        messagesAttempted: 0,
        messagesFiltered: 0,
        errorsCount: 0,
        lastPublishMs: 0,
      }),
    });
    await engine.start();
    engine.runtime.spawn("pump", 1);
    const stopping = engine.stop();
    engine.bus.on("engine:reset", () => gate.resolve());

    const result = await engine.execute({ type: "resetFactory" });
    await stopping;

    expect(result.success).toBe(true);
    const persisted = JSON.parse(await Bun.file(stateFilePath).text()) as PersistedState;
    expect(persisted.assets).toEqual([]);
  });

  test("a save during clear() keeps the stop-time flush and lands after the delete", async () => {
    const stack = createBareSchedulerStack();
    const persistence = createStatePersistence({
      factoryName: "clear-race",
      stateDir: tmpDir,
      runtime: stack.runtime,
      bus: stack.bus,
      templates: new TemplateRegistry(stack.runtime, stack.scheduler, stack.bus),
      getAdapters: () => [],
      restoreAdapter: async () => {},
    });
    const serialize = persistence.serializeState.bind(persistence);
    const gate = Promise.withResolvers<void>();
    let stalled = false;
    persistence.serializeState = async () => {
      if (!stalled) {
        stalled = true;
        await gate.promise;
      }
      return serialize();
    };
    persistence.enable();

    const flushing = persistence.flush();
    const clearing = persistence.clear();
    persistence.save();
    gate.resolve();
    await Promise.all([flushing, clearing]);

    await persistence.disable({ flush: true });
    expect(await Bun.file(persistence.getStateFilePath()).exists()).toBe(true);
  });
});

test("failed adapter reconfiguration restores disabled state and last successful settings from disk", async () => {
  const factoryName = "adapter-edit-restore";
  let fail = false;
  let starts = 0;
  const create = () => {
    const engine = createEngine({ factoryName, persistence: { enabled: true, stateDir: tmpDir } });
    engine.registerAvailableAdapter(
      "modbus",
      async () => {
        starts++;
        if (fail) throw new Error("port unavailable");
        return {
          endpoint: "stub://modbus",
          adapter: {
            name: "modbus",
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
      { host: "127.0.0.1", port: 1502 },
    );
    return engine;
  };
  const first = create();
  await first.start();
  expect((await first.enableAdapter("modbus", { port: 2502 }, true)).success).toBe(true);
  fail = true;
  expect((await first.enableAdapter("modbus", { port: 3502 }, true)).success).toBe(false);
  await first.stop();
  const saved = JSON.parse(await Bun.file(resolve(tmpDir, `${factoryName}.json`)).text());
  expect(saved.adapters).toMatchObject([
    { name: "modbus", enabled: false, config: { port: 2502 } },
  ]);
  fail = false;
  const restored = create();
  await restored.start();
  expect(starts).toBe(2);
  expect(restored.getAvailableAdapters()[0]).toMatchObject({
    enabled: false,
    config: { port: 2502 },
  });
  expect((await restored.enableAdapter("modbus")).success).toBe(true);
  expect(restored.getAvailableAdapters()[0]).toMatchObject({
    enabled: true,
    config: { port: 2502 },
  });
  await restored.stop();
});
