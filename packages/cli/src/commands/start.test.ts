import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import type { DiscoveredTemplate, MiravoTemplate } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import type { DetachedRuntimeRecord } from "../lib/detached-runtime.ts";
import { readDetachedRuntime, writeDetachedRuntime } from "../lib/detached-runtime.ts";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { captureStderr, resetExitCode, runCliCommand, withEnvVar } from "./cli-test-setup.ts";

const { writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-start"),
);
const builtinTemplateBundlesDir = resolve(
  import.meta.dir,
  "..",
  "..",
  "..",
  "content",
  "templates",
);
const BUILTIN_TEMPLATE_PATHS = readdirSync(builtinTemplateBundlesDir).map((id) =>
  resolve(builtinTemplateBundlesDir, id, `${id}.miravo.yaml`),
);
const DETACHED_TEST_PID = 42_426;
const DETACHED_TEST_PROCESS_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(resetExitCode);
afterEach(async () => {
  resetExitCode();
  await cleanupTmpDir();
});

const MINIMAL_MODEL = `schema_version: "2"
model:
  name: test-sensor
members:
  temperature:
    kind: variable
    data_type: Double
    access: read
    unit: degC
    generator:
      type: noise
      center: 25
      stddev: 2
`;

const MINIMAL_TEMPLATE = (modelName: string) => `kind: MiravoTemplate
version: "1"
name: test-template
areas:
  - name: area1
    lines:
      - name: line1
        assets:
          - model: ${modelName}
            count: 1
`;

function discoveredTemplate(id: string, name: string, description?: string): DiscoveredTemplate {
  return {
    path: `/tmp/${id}.miravo.yaml`,
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    areaCount: 1,
    assetAssignmentCount: 1,
    uniqueModelCount: 2,
    modelNames: ["model-a", "model-b"],
    totalAssetCount: 5,
  };
}

describe("miravo start", () => {
  test("--template with nonexistent path sets exit code 1", async () => {
    await runCliCommand(["start", "--template", "/nonexistent/path.miravo.yaml"]);
    expect(process.exitCode).toBe(1);
  });

  test("--dry-run ignores broken local template bundles, with a template path or the built-in default", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-bad-env-"));
    const brokenRoot = join(homeDir, "templates", "broken-line");
    const templatePath = await writeTmpFile("test.miravo.yaml", MINIMAL_TEMPLATE("test-sensor"));
    await writeTmpFile("test-sensor.asset.yaml", MINIMAL_MODEL);

    try {
      await mkdir(brokenRoot, { recursive: true });
      for (const [file, name] of [
        ["broken-line", "Broken Line"],
        ["extra", "Extra Line"],
      ]) {
        await Bun.write(
          join(brokenRoot, `${file}.miravo.yaml`),
          `kind: MiravoTemplate\nversion: "1"\nname: ${name}\nareas: []`,
        );
      }

      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        for (const args of [
          ["--template", templatePath, "--name", "test-sim", "--dry-run"],
          ["--dry-run"],
        ]) {
          resetExitCode();
          await runCliCommand(["start", ...args]);
          expect(process.exitCode).toBe(0);
        }
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("--dry-run ignores personal stress templates and still uses a built-in template", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-stress-fallback-"));

    try {
      for (const [id, name] of [
        ["le-stress-100k", "Litmus Edge Stress 100K"],
        ["le-stress-50k", "Litmus Edge Stress 50K"],
      ] as const) {
        const root = join(homeDir, "templates", id);
        await mkdir(root, { recursive: true });
        await Bun.write(
          join(root, `${id}.miravo.yaml`),
          MINIMAL_TEMPLATE("test-sensor").replace("test-template", name),
        );
      }

      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        await runCliCommand(["start", "--dry-run"]);
      });

      expect(process.exitCode).toBe(0);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("--dry-run refuses out-of-bounds model parameter overrides", async () => {
    const templatePath = await writeTmpFile(
      "bounds.miravo.yaml",
      `kind: MiravoTemplate
version: "1"
name: Bounds
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: hvac-rtu
            parameters: { zone_setpoint_cool_c: 17 }
`,
    );
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();

    const originalWrite = process.stderr.write.bind(process.stderr);
    let stderr = "";
    process.stderr.write = ((chunk: unknown) => {
      stderr += String(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      await runCliCommand(["start", "-t", templatePath, "--dry-run", "--no-input", "--no-ui"]);
    } finally {
      process.stderr.write = originalWrite;
    }

    expect(process.exitCode).toBe(3);
    expect(stderr).toContain("zone_setpoint_cool_c=17");
    expect(stderr).toContain("between 18 and 30");
    expect(stderr).toContain("areas[0].lines[0].assets[0].parameters");
  });

  test("--template none starts an empty runtime in dry-run mode", async () => {
    await runCliCommand(["start", "--template", "none", "--name", "local", "--dry-run"]);

    expect(process.exitCode).toBe(0);
  });

  test("--template none rejects boot+load template lists", async () => {
    await runCliCommand(["start", "--template", "none,water-treatment", "--dry-run"]);

    expect(process.exitCode).toBe(1);
  });

  test("--template none ignores persisted snapshots and writes no new snapshot", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-none-stateless-"));

    try {
      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        const { createCatalog } = await import("../lib/template-locator.ts");
        const { createEmptyEngine, loadBuiltinModelRoots } = await import(
          "./start/engine-setup.ts"
        );

        const catalog = createCatalog();
        const builtinModelRoots = await loadBuiltinModelRoots(catalog);
        const stateDir = join(homeDir, "state");
        const stateFilePath = join(stateDir, "stateless-none.json");
        await mkdir(stateDir, { recursive: true });
        const previousSnapshot = JSON.stringify(
          {
            version: 4,
            savedAt: new Date().toISOString(),
            factoryName: "stateless-none",
            models: ["pump"],
            assets: [
              {
                id: "pump-001",
                model: "pump",
                browsePath: ["site", "line", "pump-001"],
                parameters: {},
                lifecycleStage: "new",
                operatingHours: 0,
                activeFaults: [],
                observationState: {},
                faultState: {},
              },
            ],
            templates: [],
            adapters: [],
          },
          null,
          2,
        );
        await Bun.write(stateFilePath, previousSnapshot);
        const engine = createEmptyEngine(
          42,
          { mqtt: false },
          "stateless-none",
          builtinModelRoots,
          catalog,
        );

        await engine.start();
        expect(engine.getState().assets).toHaveLength(0);
        await engine.stop();

        expect(await Bun.file(stateFilePath).text()).toBe(previousSnapshot);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("--template none stays stateless after runtime mutations", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-none-mutations-"));

    try {
      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        const { createCatalog } = await import("../lib/template-locator.ts");
        const { createEmptyEngine, loadBuiltinModelRoots } = await import(
          "./start/engine-setup.ts"
        );

        const catalog = createCatalog();
        const builtinModelRoots = await loadBuiltinModelRoots(catalog);
        const stateDir = join(homeDir, "state");
        const stateFilePath = join(stateDir, "stateless-none-mutations.json");
        await mkdir(stateDir, { recursive: true });
        const previousSnapshot = JSON.stringify(
          {
            version: 4,
            savedAt: new Date().toISOString(),
            factoryName: "stateless-none-mutations",
            models: [],
            assets: [],
            templates: [],
            adapters: [],
          },
          null,
          2,
        );
        await Bun.write(stateFilePath, previousSnapshot);
        const engine = createEmptyEngine(
          42,
          { mqtt: false },
          "stateless-none-mutations",
          builtinModelRoots,
          catalog,
        );

        engine.runtime.registerModel({
          schema_version: "2",
          model: { name: "pump" },
          parameters: {
            rated_rpm: { type: "float", default: 1500, unit: "rpm" },
          },
          members: {
            rpm: {
              kind: "variable",
              data_type: "Double",
              access: "read",
              unit: "rpm",
              generator: {
                type: "sine",
                center: "$param.rated_rpm",
                amplitude: 50,
                period: 60,
              },
            },
          },
        });

        await engine.start();
        const spawnResult = await engine.execute({ type: "spawn", model: "pump", count: 1 });
        expect(spawnResult.success).toBe(true);
        const setParameterResult = await engine.execute({
          type: "setParameter",
          assetId: "pump-001",
          parameter: "rated_rpm",
          value: 1800,
        });
        expect(setParameterResult.success).toBe(true);
        await engine.stop();

        expect(await Bun.file(stateFilePath).text()).toBe(previousSnapshot);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("--template none with --fresh clears any existing snapshot", async () => {
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-none-fresh-"));

    try {
      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        const { createCatalog } = await import("../lib/template-locator.ts");
        const { createEmptyEngine, loadBuiltinModelRoots } = await import(
          "./start/engine-setup.ts"
        );

        const catalog = createCatalog();
        const builtinModelRoots = await loadBuiltinModelRoots(catalog);
        const stateDir = join(homeDir, "state");
        const stateFilePath = join(stateDir, "stateless-none-reset.json");
        await mkdir(stateDir, { recursive: true });
        await Bun.write(
          stateFilePath,
          JSON.stringify({
            version: 4,
            savedAt: new Date().toISOString(),
            factoryName: "stateless-none-reset",
            models: [],
            assets: [],
            templates: [],
            adapters: [],
          }),
        );
        const engine = createEmptyEngine(
          42,
          { mqtt: false, fresh: true },
          "stateless-none-reset",
          builtinModelRoots,
          catalog,
        );

        await engine.start();
        await engine.stop();

        expect(await Bun.file(stateFilePath).exists()).toBe(false);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("invalid template YAML sets exit code 3", async () => {
    const templatePath = await writeTmpFile("bad.miravo.yaml", "not: valid: yaml: [");
    await runCliCommand(["start", "--template", templatePath]);
    expect(process.exitCode).toBe(3);
  });

  test.each([
    ["MIRAVO_MQTT_PORT", "abc"],
    ["MIRAVO_ADMIN_PORT", "NaN"],
  ])("invalid %s env var sets exit code 1", async (name, value) => {
    await withEnvVar(name, value, async () => {
      await runCliCommand(["start", "--dry-run"]);
      expect(process.exitCode).toBe(1);
    });
  });

  test.each(BUILTIN_TEMPLATE_PATHS)(
    "built-in template dry-run succeeds: %s",
    async (templatePath) => {
      await runCliCommand(["start", "--template", templatePath, "--dry-run"]);
      expect(process.exitCode).toBe(0);
    },
  );

  test("a blank MIRAVO_ADMIN_HOST is rejected as the admin bind host", async () => {
    await withEnvVar("MIRAVO_ADMIN_HOST", " ", async () => {
      const stderr = await captureStderr(() =>
        runCliCommand(["start", "--template", "none", "--dry-run"]),
      );
      expect(process.exitCode).toBe(1);
      expect(stderr).toContain("invalid admin server host: value is empty");
    });
  });
});

describe("compiled console path helpers", () => {
  test("detects Bun compiled virtual roots on Unix and Windows", async () => {
    const { isCompiledBunEntrypoint } = await import("./start/index.ts");

    expect(isCompiledBunEntrypoint("/$bunfs/root/index.js")).toBe(true);
    expect(isCompiledBunEntrypoint("B:/~BUN/root/index.js")).toBe(true);
    expect(isCompiledBunEntrypoint("B:\\~BUN\\root\\index.js")).toBe(true);
    expect(isCompiledBunEntrypoint("/usr/local/bin/miravo")).toBe(false);
  });

  test("resolves console-dist beside compiled binary path", async () => {
    const { resolveCompiledSiblingConsoleDir } = await import("./start/index.ts");
    const binaryPath = await writeTmpFile("compiled/miravo.exe", "");
    const consoleIndexPath = await writeTmpFile(
      "compiled/console-dist/index.html",
      "<!doctype html><title>miravo</title>",
    );
    const expectedConsoleDir = resolve(consoleIndexPath, "..");

    expect(resolveCompiledSiblingConsoleDir(binaryPath)).toBe(expectedConsoleDir);
  });
});

describe("console status", () => {
  test("serves at the admin url root when the console build exists", async () => {
    const { resolveConsoleStatus } = await import("./start/display.ts");
    const index = await writeTmpFile("console/index.html", "<!doctype html>");

    expect(resolveConsoleStatus(true, dirname(index), "http://127.0.0.1:8080")).toEqual({
      url: "http://127.0.0.1:8080/",
      warning: null,
    });
  });

  test("warns with the fix when the console build is missing", async () => {
    const { resolveConsoleStatus } = await import("./start/display.ts");
    const warning =
      "Console unavailable: console-dist/ not found next to the miravo binary. Reinstall Miravo with the steps for your platform at https://miravo.litmus.dev/docs#install-miravo-yourself, or pass --no-ui.";

    expect(resolveConsoleStatus(true, undefined, "http://127.0.0.1:8080")).toEqual({
      url: null,
      warning,
    });
    expect(resolveConsoleStatus(true, join(tmpdir(), "no-such-console"), "http://x:1")).toEqual({
      url: null,
      warning,
    });
  });

  test("--no-ui is silent", async () => {
    const { resolveConsoleStatus } = await import("./start/display.ts");

    expect(resolveConsoleStatus(false, undefined, "http://127.0.0.1:8080")).toEqual({
      url: null,
      warning: null,
    });
  });

  test("--dry-run --json reports consoleUrl null with --no-ui", async () => {
    await writeTmpFile("test-sensor.asset.yaml", MINIMAL_MODEL);
    const templatePath = await writeTmpFile("test.miravo.yaml", MINIMAL_TEMPLATE("test-sensor"));
    const originalWrite = process.stdout.write.bind(process.stdout);
    let output = "";
    process.stdout.write = ((chunk: unknown) => {
      output += String(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      await runCliCommand(["start", "-t", templatePath, "--dry-run", "--json", "--no-ui"]);
    } finally {
      process.stdout.write = originalWrite;
    }

    expect(JSON.parse(output).consoleUrl).toBeNull();
  });
});

describe("detached daemon shutdown cleanup", () => {
  test("registers detached pointer cleanup as a finalize task", async () => {
    const { registerDetachedRuntimeCleanup } = await import("./start/index.ts");
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-detached-cleanup-"));
    const runtime: DetachedRuntimeRecord = {
      pid: 12_345,
      adminPort: 8080,
      adminHost: "127.0.0.1",
      processId: "run-cleanup",
      hostname: hostname(),
      startedAt: "2026-04-29T00:00:00Z",
      name: "cleanup-env",
      templatePath: "/tmp/cleanup-env.miravo.yaml",
    };
    const tasks: Array<() => void | Promise<void>> = [];

    try {
      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        await writeDetachedRuntime(runtime);

        registerDetachedRuntimeCleanup(
          {
            addTask(stage, name, run) {
              expect(stage).toBe("finalize");
              expect(name).toBe("detached runtime pointer");
              tasks.push(run);
            },
          },
          "run-cleanup",
          12_345,
        );

        expect(tasks).toHaveLength(1);
        const task = tasks[0];
        if (!task) throw new Error("Expected detached cleanup task to be registered.");
        await task();
        expect(await readDetachedRuntime()).toBeNull();
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  test("leaves a pointer owned by another process untouched", async () => {
    const { registerDetachedRuntimeCleanup } = await import("./start/index.ts");
    const homeDir = await mkdtemp(join(tmpdir(), "miravo-start-detached-keep-"));
    const runtime: DetachedRuntimeRecord = {
      pid: 12_345,
      adminPort: 8080,
      adminHost: "127.0.0.1",
      processId: "run-other",
      hostname: hostname(),
      startedAt: "2026-04-29T00:00:00Z",
    };
    const tasks: Array<() => void | Promise<void>> = [];

    try {
      await withEnvVar("MIRAVO_HOME", homeDir, async () => {
        await writeDetachedRuntime(runtime);
        registerDetachedRuntimeCleanup(
          {
            addTask(_stage, _name, run) {
              tasks.push(run);
            },
          },
          "run-mine",
          12_345,
        );
        await tasks[0]?.();
        expect(await readDetachedRuntime()).toEqual(runtime);
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});

function createTemplateWithNamespace(namespace?: MiravoTemplate["namespace"]): MiravoTemplate {
  return {
    kind: "MiravoTemplate",
    version: "1",
    name: "test-template",
    namespace,
    areas: [
      {
        name: "area1",
        lines: [
          {
            name: "line1",
            assets: [{ model: "test-sensor", count: 1, variation: 0 }],
          },
        ],
      },
    ],
  };
}

function createTemplateWithProtocolConfigs(): MiravoTemplate {
  return {
    ...createTemplateWithNamespace({ prefix: "factory" }),
    protocols: {
      mqtt: {
        port: 1889,
        host: "127.0.0.1",
        embedded: true,
        retain: false,
        metadata: "base",
        payload: "envelope",
      },
      opcua: { port: 4851, host: "127.0.0.1", security: "none" },
      modbus: { port: 1602, host: "127.0.0.1" },
    },
  };
}

describe("resolveFactoryName", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "miravo-factory-name-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("priority: --name > MIRAVO_NAME > the home's default", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");
    const base = { home, persist: true };

    expect(await resolveFactoryName({ ...base, cliName: "cli-name", envName: "env-name" })).toBe(
      "cli-name",
    );
    expect(await resolveFactoryName({ ...base, envName: "env-name" })).toBe("env-name");
    expect(await resolveFactoryName(base)).toMatch(/^miravo-[a-f0-9]{12}$/);
  });

  test("every start without a name resumes the same default factory of a home", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");

    const first = await resolveFactoryName({ home, persist: true });
    expect(await resolveFactoryName({ home, persist: true })).toBe(first);
    expect(await Bun.file(join(home, "factory-name")).text()).toBe(`${first}\n`);

    const other = await mkdtemp(join(tmpdir(), "miravo-factory-name-other-"));
    try {
      expect(await resolveFactoryName({ home: other, persist: true })).not.toBe(first);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("a dry run does not create the default name", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");

    expect(await resolveFactoryName({ home, persist: false })).toMatch(/^miravo-[a-f0-9]{12}$/);
    expect(await Bun.file(join(home, "factory-name")).exists()).toBe(false);
  });

  test("ignores blank explicit names before falling back", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");

    expect(
      await resolveFactoryName({ home, persist: true, cliName: "", envName: "env-local" }),
    ).toBe("env-local");
    expect(await resolveFactoryName({ home, persist: true, envName: "  " })).toMatch(
      /^miravo-[a-f0-9]{12}$/,
    );
  });

  test("rejects invalid names with special characters", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");

    for (const cliName of ["UPPER-CASE", "has spaces", "-leading-hyphen"]) {
      await expect(resolveFactoryName({ home, persist: true, cliName })).rejects.toThrow(
        "Invalid factory name",
      );
    }
    expect(await resolveFactoryName({ home, persist: true, cliName: "x" })).toBe("x");
  });

  test("rejects a corrupted default name file with the fix", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");
    await Bun.write(join(home, "factory-name"), "Not A Name\n");

    await expect(resolveFactoryName({ home, persist: true })).rejects.toThrow(
      "Invalid default factory name",
    );
  });

  test("an unwritable home fails with the fix, not a raw filesystem error", async () => {
    const { resolveFactoryName } = await import("./start/index.ts");
    await chmod(home, 0o500);
    try {
      await expect(resolveFactoryName({ home, persist: true })).rejects.toThrow(
        "Cannot save the default factory name",
      );
    } finally {
      await chmod(home, 0o700);
    }
  });
});

describe("resolveProtocolBootPlans", () => {
  test("preserves restored adapter state when no explicit protocol overrides are provided", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: {},
        optionSources: {},
        restoredFromPersistence: true,
      }),
    ).toEqual([
      { name: "s7", shouldEnable: false, overrideRestore: false },
      { name: "sparkplug", shouldEnable: false, overrideRestore: false },
      { name: "mqtt", shouldEnable: true, overrideRestore: false },
      { name: "opcua", shouldEnable: false, overrideRestore: false },
      { name: "modbus", shouldEnable: false, overrideRestore: false },
    ]);
  });

  test("applies boot defaults when no persisted snapshot was restored", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: {},
        optionSources: {},
        restoredFromPersistence: false,
      }),
    ).toEqual([
      { name: "s7", shouldEnable: false, overrideRestore: true },
      { name: "sparkplug", shouldEnable: false, overrideRestore: true },
      { name: "mqtt", shouldEnable: true, overrideRestore: true },
      { name: "opcua", shouldEnable: false, overrideRestore: true },
      { name: "modbus", shouldEnable: false, overrideRestore: true },
    ]);
  });

  test("treats explicit MQTT disable as authoritative over persisted state", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: { mqtt: false },
        optionSources: { mqtt: "cli" },
        restoredFromPersistence: true,
      }),
    ).toContainEqual({ name: "mqtt", shouldEnable: false, overrideRestore: true });
  });

  test("treats explicit CLI MQTT config overrides as authoritative over persisted config", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: { mqttPort: 1884 },
        optionSources: { mqttPort: "cli" },
        restoredFromPersistence: true,
      }),
    ).toContainEqual({ name: "mqtt", shouldEnable: true, overrideRestore: true });
  });

  test("treats explicit OPC UA enable as authoritative over persisted state", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: { opcua: true },
        optionSources: { opcua: "cli" },
        restoredFromPersistence: true,
      }),
    ).toContainEqual({ name: "opcua", shouldEnable: true, overrideRestore: true });
  });

  test("treats an explicit OPC UA port as authoritative when the template declares protocols.opcua", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: { opcuaPort: 4841 },
        optionSources: { opcuaPort: "cli" },
        restoredFromPersistence: true,
        templateProtocols: { opcua: { port: 4841, host: "127.0.0.1", security: "none" } },
      }),
    ).toContainEqual({ name: "opcua", shouldEnable: true, overrideRestore: true });
  });

  test("does not treat ignored OPC UA config flags as persisted-state overrides", async () => {
    const { resolveProtocolBootPlans } = await import("./start/index.ts");

    expect(
      resolveProtocolBootPlans({
        options: { opcuaPort: 4841 },
        optionSources: { opcuaPort: "cli" },
        restoredFromPersistence: true,
      }),
    ).toContainEqual({ name: "opcua", shouldEnable: false, overrideRestore: false });
  });
});

describe("resolveDetachAdapterConfigs", () => {
  test("uses template adapter configs when no CLI/env overrides are provided", async () => {
    const { resolveDetachAdapterConfigs } = await import("./start/index.ts");

    const withProtocols = createTemplateWithProtocolConfigs();

    expect(
      resolveDetachAdapterConfigs({
        template: withProtocols,
        factoryName: "factory-sim",
        mqtt: { enabled: true, portOverride: undefined, overrides: {} },
        opcua: {
          enabled: true,
          portOverride: undefined,
          hostOverride: undefined,
          writeBudgetOverride: undefined,
        },
        modbus: { enabled: true, portOverride: undefined, hostOverride: undefined },
      }),
    ).toEqual({
      mqtt: { port: 1889, host: "127.0.0.1", embedded: true },
      opcua: { port: 4851, host: "127.0.0.1" },
      modbus: { port: 1602, host: "127.0.0.1" },
    });
  });

  test("CLI/env overrides take precedence over template values", async () => {
    const { resolveDetachAdapterConfigs } = await import("./start/index.ts");

    const withProtocols = createTemplateWithProtocolConfigs();

    expect(
      resolveDetachAdapterConfigs({
        template: withProtocols,
        factoryName: "factory-sim",
        mqtt: {
          enabled: true,
          portOverride: 1999,
          overrides: { host: "0.0.0.0" },
        },
        opcua: {
          enabled: true,
          portOverride: 4852,
          hostOverride: "0.0.0.0",
          writeBudgetOverride: undefined,
        },
        modbus: { enabled: true, portOverride: 1702, hostOverride: "0.0.0.0" },
      }),
    ).toEqual({
      mqtt: { port: 1999, host: "0.0.0.0", embedded: true },
      opcua: { port: 4852, host: "0.0.0.0" },
      modbus: { port: 1702, host: "0.0.0.0" },
    });
  });

  test("returns disabled placeholders when adapters are disabled", async () => {
    const { resolveDetachAdapterConfigs } = await import("./start/index.ts");
    const template = createTemplateWithNamespace({ prefix: "factory" });

    expect(
      resolveDetachAdapterConfigs({
        template,
        factoryName: "factory-sim",
        mqtt: { enabled: false, portOverride: 1999, overrides: { host: "0.0.0.0" } },
        opcua: {
          enabled: false,
          portOverride: 4852,
          hostOverride: "0.0.0.0",
          writeBudgetOverride: 4096,
        },
        modbus: { enabled: false, portOverride: 1702, hostOverride: "0.0.0.0" },
      }),
    ).toEqual({
      mqtt: { port: undefined, host: undefined, embedded: false },
      opcua: { port: undefined, host: undefined },
      modbus: { port: undefined, host: undefined },
    });
  });

  test("marks external MQTT mode as non-embedded for detach conflict checks", async () => {
    const { resolveDetachAdapterConfigs } = await import("./start/index.ts");
    const template = createTemplateWithNamespace({ prefix: "factory" });

    expect(
      resolveDetachAdapterConfigs({
        template,
        factoryName: "factory-sim",
        mqtt: {
          enabled: true,
          portOverride: undefined,
          overrides: { mode: "external", url: "mqtt://broker.example.com:1883" },
        },
        opcua: {
          enabled: false,
          portOverride: undefined,
          hostOverride: undefined,
          writeBudgetOverride: undefined,
        },
        modbus: { enabled: false, portOverride: undefined, hostOverride: undefined },
      }).mqtt.embedded,
    ).toBe(false);
  });
});

describe("error context aggregation", () => {
  test("normalizeErrorContext redacts high-cardinality fragments", async () => {
    const { normalizeErrorContext } = await import("./start/index.ts");

    expect(normalizeErrorContext('generator="rpm" asset="pump-001" tick=42')).toBe(
      'generator="rpm" asset="*" tick=*',
    );
    expect(normalizeErrorContext('spawn:unknown-parameter model="pump-model"')).toBe(
      'spawn:unknown-parameter model="*"',
    );
  });

  test("incrementErrorContextCount caps unique keys and accumulates in overflow bucket", async () => {
    const { incrementErrorContextCount } = await import("./start/index.ts");
    const counts = new Map<string, number>();

    for (let i = 0; i < 256; i++) {
      incrementErrorContextCount(counts, `context-${i}`);
    }

    incrementErrorContextCount(counts, "context-256");
    incrementErrorContextCount(counts, "context-257");

    expect(counts.size).toBe(257);
    expect(counts.get("__overflow__")).toBe(2);
    expect(counts.get("context-0")).toBe(1);
  });
});

describe("template picker choices", () => {
  test("prompt gate disables template picker for --no-input, --detach, and --dry-run", async () => {
    const { shouldPromptForTemplate } = await import("./start/index.ts");

    expect(shouldPromptForTemplate({})).toBe(true);
    expect(shouldPromptForTemplate({ input: false })).toBe(false);
    expect(shouldPromptForTemplate({ detach: true })).toBe(false);
    expect(shouldPromptForTemplate({ dryRun: true })).toBe(false);
  });

  test("start -d --no-input skips the picker through the CLI action under TTY", async () => {
    const testHome = await mkdtemp(join(tmpdir(), "miravo-start-no-input-detach-"));
    const originalFetch = globalThis.fetch;
    const originalSpawn = Bun.spawn;
    const originalKill = process.kill;
    const originalRandomUUID = crypto.randomUUID;
    const originalArgv = [...process.argv];
    const originalHome = Bun.env["MIRAVO_HOME"];
    const selectMock = mock(() => {
      throw new Error("template picker should not be called");
    });
    const clackPrompts = await import("@clack/prompts");

    await mock.module("@clack/prompts", () => ({
      ...clackPrompts,
      select: selectMock,
    }));

    try {
      Bun.env["MIRAVO_HOME"] = testHome;
      process.argv = ["bun", "miravo", "start", "-d", "--no-input"];
      crypto.randomUUID = () => DETACHED_TEST_PROCESS_ID;
      process.kill = ((pid: number, signal?: number | NodeJS.Signals) => {
        if (pid === DETACHED_TEST_PID && (signal === 0 || signal === undefined)) {
          return true;
        }
        return originalKill(pid, signal);
      }) as typeof process.kill;

      let unrefCalled = false;
      let childName: string | undefined;
      Bun.spawn = ((options: { readonly cmd: readonly string[]; readonly detached?: boolean }) => {
        const nameIndex = options.cmd.indexOf("--name");
        expect(options.detached).toBe(true);
        expect(options.cmd).toContain("--no-input");
        expect(options.cmd).not.toContain("-d");
        expect(nameIndex).toBeGreaterThan(0);
        childName = options.cmd[nameIndex + 1];
        return {
          pid: DETACHED_TEST_PID,
          unref() {
            unrefCalled = true;
          },
        } as ReturnType<typeof Bun.spawn>;
      }) as unknown as typeof Bun.spawn;

      globalThis.fetch = (async (input) => {
        const url = String(input);
        if (url.endsWith(`${ADMIN_API_PREFIX}/readyz`)) {
          return Response.json(
            { status: "ok", processId: DETACHED_TEST_PROCESS_ID },
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await Bun.write(
        join(testHome, `startup-${DETACHED_TEST_PROCESS_ID}.json`),
        JSON.stringify({
          schemaVersion: 1,
          status: "ready",
          processId: DETACHED_TEST_PROCESS_ID,
          pid: DETACHED_TEST_PID,
          adminUrl: "http://127.0.0.1:8080",
          seed: 42,
          speed: 1,
          templateIds: [],
          protocols: {},
          console: { url: null, warning: null },
        }),
      );
      await runCliCommand(["start", "-d", "--no-input"], { interactive: true });

      expect(process.exitCode).toBe(0);
      expect(`${childName}\n`).toBe(await Bun.file(join(testHome, "factory-name")).text());
      expect(selectMock).not.toHaveBeenCalled();
      expect(unrefCalled).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      Bun.spawn = originalSpawn;
      process.kill = originalKill;
      crypto.randomUUID = originalRandomUUID;
      process.argv = originalArgv;
      if (originalHome === undefined) {
        delete Bun.env["MIRAVO_HOME"];
      } else {
        Bun.env["MIRAVO_HOME"] = originalHome;
      }
      mock.restore();
      await rm(testHome, { recursive: true, force: true });
    }
  });

  test("buildBuiltinTemplateChoices defaults to a real template before empty runtime", async () => {
    const { buildBuiltinTemplateChoices } = await import("./start/index.ts");
    const choices = buildBuiltinTemplateChoices([
      discoveredTemplate("stress-50k", "Stress Benchmark 50K"),
      discoveredTemplate("water-treatment", "Water Treatment Plant"),
      discoveredTemplate(
        "smart-factory",
        "Smart Factory Production Line",
        "Discrete manufacturing line",
      ),
      discoveredTemplate("stress-10k", "Stress Benchmark 10K"),
    ]);

    expect(choices.map((choice) => choice.label)).toEqual([
      "Smart Factory Production Line (default)",
      "Industrial Templates",
      "  \u2514\u2500 Water Treatment Plant",
      "Stress & Benchmark",
      "  \u251C\u2500 Stress Benchmark 10K",
      "  \u2514\u2500 Stress Benchmark 50K",
      "Empty runtime",
      "None",
    ]);
    expect(choices[0]?.disabled).toBeUndefined();
    expect(choices[0]?.hint).toContain("Discrete manufacturing line");
    expect(choices[1]?.disabled).toBe(true);
    expect(choices[6]?.disabled).toBe(true);
    expect(choices[7]?.hint).toBe("Start empty runtime with zero assets.");
    expect(choices[4]?.hint).toContain("stress-10k");
  });
});
