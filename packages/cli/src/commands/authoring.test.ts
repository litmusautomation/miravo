import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadAssetModel } from "@miravo/core";
import { parse as parseYAML } from "yaml";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { captureStderr, runCliCommand } from "./cli-test-setup.ts";

configureLogger({ quiet: true });

const BUILTIN_TEMPLATE_IDS = readdirSync(resolve(import.meta.dir, "../../../content/templates"));

let previousCwd: string;
let previousHome: string | undefined;
let testRoot: string;
let testHome: string;
let workDir: string;

beforeEach(async () => {
  previousCwd = process.cwd();
  previousHome = Bun.env["MIRAVO_HOME"];
  testRoot = await mkdtemp(join(tmpdir(), "miravo-authoring-test-"));
  testHome = join(testRoot, "home");
  workDir = join(testRoot, "work");
  await mkdir(testHome, { recursive: true });
  await mkdir(workDir, { recursive: true });
  Bun.env["MIRAVO_HOME"] = testHome;
  process.chdir(workDir);
  process.exitCode = 0;
});

afterEach(async () => {
  process.chdir(previousCwd);
  if (previousHome === undefined) {
    delete Bun.env["MIRAVO_HOME"];
  } else {
    Bun.env["MIRAVO_HOME"] = previousHome;
  }
  process.exitCode = 0;
  await rm(testRoot, { recursive: true, force: true });
});

describe("miravo templates and models list", () => {
  test("templates list --source builtin emits built-ins with their models", async () => {
    const stdout = await captureStdout(() =>
      runCliCommand(["templates", "list", "--source", "builtin", "--json"]),
    );
    const parsed = JSON.parse(stdout) as Array<{
      id: string;
      source: { kind: string };
      modelNames: string[];
    }>;

    expect(process.exitCode).toBe(0);
    expect(parsed.every((template) => template.source.kind === "builtin")).toBe(true);
    const smartFactory = parsed.find((template) => template.id === "smart-factory");
    expect(smartFactory?.modelNames).toContain("centrifugal-pump");
  });

  test("templates inspect --json carries the bundle and entry paths", async () => {
    const stdout = await captureStdout(() =>
      runCliCommand(["templates", "inspect", "smart-factory", "--json"]),
    );
    const parsed = JSON.parse(stdout) as { id: string; path: string; entryPath: string };

    expect(process.exitCode).toBe(0);
    expect(parsed.id).toBe("smart-factory");
    expect(parsed.entryPath).toBe(join(parsed.path, "smart-factory.miravo.yaml"));
  });

  test("models list --source builtin emits only built-in models", async () => {
    await runCliCommand(["init", "packaging-line"]);
    await runCliCommand(["models", "add", "local-pump", "--in", "packaging-line"]);
    const stdout = await captureStdout(() =>
      runCliCommand(["models", "list", "--source", "builtin", "--json"]),
    );
    const parsed = JSON.parse(stdout) as Array<{ name: string; source: string }>;

    expect(process.exitCode).toBe(0);
    expect(parsed.some((model) => model.name === "centrifugal-pump")).toBe(true);
    expect(parsed.some((model) => model.name === "local-pump")).toBe(false);
    expect(parsed.every((model) => model.source === "builtin")).toBe(true);
  });
});

describe("miravo init", () => {
  test("init creates an entry-only personal factory", async () => {
    await runCliCommand(["init", "packaging-line"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("packaging-line", "packaging-line.miravo.yaml")).exists()).toBe(
      true,
    );
    expect(await Bun.file(envFile("packaging-line", "packaging-line.asset.yaml")).exists()).toBe(
      false,
    );
  });

  test("init --from forks a built-in factory", async () => {
    await runCliCommand(["init", "copied-factory", "--from", "smart-factory"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("copied-factory", "copied-factory.miravo.yaml")).exists()).toBe(
      true,
    );
    expect(await Bun.file(envFile("copied-factory", "centrifugal-pump.asset.yaml")).exists()).toBe(
      false,
    );
  });

  test("init --from accepts namespace factory refs", async () => {
    await makeNamespaceSource();

    await runCliCommand(["init", "namespace-copy", "--from", "acme/cnc-line"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("namespace-copy", "namespace-copy.miravo.yaml")).exists()).toBe(
      true,
    );
    expect(await Bun.file(envFile("namespace-copy", "centrifugal-pump.asset.yaml")).exists()).toBe(
      true,
    );
  });

  test("init --from accepts absolute factory folders", async () => {
    await runCliCommand(["init", "source-env", "--from", "smart-factory"]);
    await runCliCommand([
      "models",
      "add",
      "source-pump",
      "--in",
      "source-env",
      "--from",
      "centrifugal-pump",
    ]);
    const sourceRoot = bundleRoot("source-env");
    process.exitCode = 0;

    await runCliCommand(["init", "absolute-copy", "--from", sourceRoot]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("absolute-copy", "absolute-copy.miravo.yaml")).exists()).toBe(
      true,
    );
    expect(await Bun.file(envFile("absolute-copy", "source-pump.asset.yaml")).exists()).toBe(true);
  });

  test("init --from missing source does not create the target folder", async () => {
    await runCliCommand(["init", "bad-copy", "--from", "missing-source"]);

    expect(process.exitCode).not.toBe(0);
    expect(await pathExists(bundleRoot("bad-copy"))).toBe(false);
  });

  test("init refuses to overwrite an existing non-empty env folder", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);
    const original = await Bun.file(envFile("packaging-line", "packaging-line.miravo.yaml")).text();

    process.exitCode = 0;
    await runCliCommand(["init", "packaging-line"]);

    expect(process.exitCode).not.toBe(0);
    const after = await Bun.file(envFile("packaging-line", "packaging-line.miravo.yaml")).text();
    expect(after).toBe(original);
  });

  test("bare init scaffolds the current folder when empty and refuses it once populated", async () => {
    await runCliCommand(["init"]);
    expect(process.exitCode).toBe(0);
    expect(await pathExists(join(workDir, "work.miravo.yaml"))).toBe(true);

    process.exitCode = 0;
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    const stderr = await captureStderr(() => runCliCommand(["init"]));

    expect(process.exitCode).toBe(1);
    expect(stderr).toContain("not empty");
    expect(stderr).toContain("empty folder");
  });

  test("init prints the absolute entry path and the exact next commands", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    const stdout = await captureStdout(() => runCliCommand(["init", "ci-factory"]));

    expect(stdout).toContain(join(testHome, "templates", "ci-factory", "ci-factory.miravo.yaml"));
    expect(stdout).toContain("miravo validate ci-factory");
    expect(stdout).toContain("miravo start -t ci-factory");
  });

  test("init --from rewrites name and namespace so forks do not share runtime identity", async () => {
    await runCliCommand(["init", "isolated-fork", "--from", "smart-factory"]);

    expect(process.exitCode).toBe(0);
    const forked = parseYAML(
      await Bun.file(envFile("isolated-fork", "isolated-fork.miravo.yaml")).text(),
    ) as { name: string; namespace: unknown };

    expect(forked.name).toBe("Isolated Fork");
    expect(forked.namespace).toEqual({ prefix: "isolated-fork" });
  });
});

describe("miravo models add", () => {
  test("add creates a blank model in a target factory", async () => {
    await runCliCommand(["init", "packaging-line"]);
    await runCliCommand(["models", "add", "pump", "--in", "packaging-line"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("packaging-line", "pump.asset.yaml")).exists()).toBe(true);
  });

  test("add --from forks from a built-in model source", async () => {
    await runCliCommand(["init", "packaging-line"]);
    await runCliCommand([
      "models",
      "add",
      "pump-copy",
      "--in",
      "packaging-line",
      "--from",
      "centrifugal-pump",
    ]);

    expect(process.exitCode).toBe(0);
    const model = await loadAssetModel(envFile("packaging-line", "pump-copy.asset.yaml"));
    expect(model.model.name).toBe("pump-copy");
  });

  test("add --from accepts namespace model sources", async () => {
    await makeNamespaceSource();
    await runCliCommand(["init", "packaging-line"]);
    await runCliCommand([
      "models",
      "add",
      "namespace-pump",
      "--in",
      "packaging-line",
      "--from",
      "acme/cnc-line/centrifugal-pump",
    ]);

    expect(process.exitCode).toBe(0);
    const model = await loadAssetModel(envFile("packaging-line", "namespace-pump.asset.yaml"));
    expect(model.model.name).toBe("namespace-pump");
  });

  test("add --from accepts absolute model file sources", async () => {
    await runCliCommand(["init", "source-env"]);
    await runCliCommand([
      "models",
      "add",
      "source-pump",
      "--in",
      "source-env",
      "--from",
      "centrifugal-pump",
    ]);
    await runCliCommand(["init", "target-env"]);
    const sourcePath = envFile("source-env", "source-pump.asset.yaml");

    await runCliCommand([
      "models",
      "add",
      "absolute-copy",
      "--in",
      "target-env",
      "--from",
      sourcePath,
    ]);

    expect(process.exitCode).toBe(0);
    const model = await loadAssetModel(envFile("target-env", "absolute-copy.asset.yaml"));
    expect(model.model.name).toBe("absolute-copy");
  });
});

describe("miravo validate and lint", () => {
  test("validate passes for a generated factory", async () => {
    await runCliCommand(["init", "packaging-line"]);
    await runCliCommand(["validate", "packaging-line"]);

    expect(process.exitCode).toBe(0);
  });

  test("validate reports every schema issue with path, line and hint", async () => {
    await runCliCommand(["init", "bad-schema"]);
    await Bun.write(
      envFile("bad-schema", "bad-schema.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Bad Schema
areas:
  - name: area
    lines:
      - name: line
        assets:
          - { model: belt-conveyor, id: outfeed-001, speed: 2 }
settings:
  time_multiplier: 5000
`,
    );
    process.exitCode = 0;

    const stdout = await captureStdout(() => runCliCommand(["validate", "bad-schema", "--json"]));
    const parsed = JSON.parse(stdout) as {
      diagnostics: Array<{ file: string; line: number; message: string; hint: string }>;
    };

    expect(process.exitCode).toBe(3);
    expect(parsed.diagnostics.map(({ file, line, message }) => ({ file, line, message }))).toEqual([
      {
        file: "bad-schema.miravo.yaml",
        line: 9,
        message: 'areas[0].lines[0].assets[0]: unknown key "speed"',
      },
      {
        file: "bad-schema.miravo.yaml",
        line: 11,
        message: "settings.time_multiplier: 5000 is above the maximum 1000",
      },
    ]);
    expect(parsed.diagnostics[0]?.hint).toContain("Allowed keys: model, id, count");
    expect(parsed.diagnostics[1]?.hint).toBe("Allowed range: > 0 and <= 1000.");
  });

  test("validate suggests the closest model name for a misspelled reference", async () => {
    await runCliCommand(["init", "typo-line"]);
    await Bun.write(
      envFile("typo-line", "typo-line.miravo.yaml"),
      `kind: MiravoTemplate
version: "1"
name: Typo Line
areas:
  - name: area
    lines:
      - name: line
        assets:
          - model: centrifugal-pmp
`,
    );
    process.exitCode = 0;

    const stdout = await captureStdout(() => runCliCommand(["validate", "typo-line", "--json"]));
    const parsed = JSON.parse(stdout) as {
      valid: boolean;
      diagnostics: Array<{ severity: string; line: number; message: string }>;
    };

    expect(process.exitCode).toBe(3);
    expect(parsed.valid).toBe(false);
    expect(parsed.diagnostics[0]?.severity).toBe("error");
    expect(parsed.diagnostics[0]?.line).toBe(9);
    expect(parsed.diagnostics[0]?.message).toContain('Did you mean "centrifugal-pump"?');
  });

  test("validate rejects unreferenced sibling assets with filename/name mismatches", async () => {
    await runCliCommand(["init", "packaging-line"]);
    await Bun.write(
      envFile("packaging-line", "wrong-name.asset.yaml"),
      `schema_version: "2"
model:
  name: other-name
members:
  status:
    kind: property
    data_type: String
    access: read
    default: idle
`,
    );
    process.exitCode = 0;

    const stdout = await captureStdout(() =>
      runCliCommand(["validate", "packaging-line", "--json"]),
    );
    const parsed = JSON.parse(stdout) as {
      valid: boolean;
      diagnostics: Array<{ severity: string; file: string; message: string }>;
    };

    expect(process.exitCode).toBe(3);
    expect(parsed.valid).toBe(false);
    expect(
      parsed.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.file === "wrong-name.asset.yaml" &&
          diagnostic.message.includes('model.name "other-name"'),
      ),
    ).toBe(true);
  });

  test.each(BUILTIN_TEMPLATE_IDS)(
    "built-in template %s lints with zero diagnostics",
    async (id) => {
      const stdout = await captureStdout(() => runCliCommand(["lint", id, "--json", "--strict"]));
      const parsed = JSON.parse(stdout) as {
        valid: boolean;
        diagnostics: { file: string; message: string }[];
      };

      expect(parsed.diagnostics.map((d) => `${d.file}: ${d.message}`)).toEqual([]);
      expect(parsed.valid).toBe(true);
      expect(process.exitCode).toBe(0);
    },
  );

  test("validate and lint refuse out-of-bounds model parameter overrides", async () => {
    await mkdir(bundleRoot("bounds"), { recursive: true });
    await Bun.write(
      envFile("bounds", "bounds.miravo.yaml"),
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

    for (const command of ["validate", "lint"]) {
      process.exitCode = 0;
      const stdout = await captureStdout(() => runCliCommand([command, "bounds", "--json"]));

      expect(process.exitCode).toBe(3);
      expect(stdout).toContain("zone_setpoint_cool_c=17");
      expect(stdout).toContain("between 18 and 30");
      expect(stdout).toContain("areas[0].lines[0].assets[0].parameters");
    }
  });

  test("lint of a user bundle reports only its own files, once each, with bundle-relative paths", async () => {
    await runCliCommand(["init", "demo"]);
    await runCliCommand(["models", "add", "my-comp", "--in", "demo", "--from", "air-compressor"]);
    const modelPath = join(bundleRoot("demo"), "my-comp.asset.yaml");
    const model = await Bun.file(modelPath).text();
    await Bun.write(modelPath, model.replace(/^\s+scale: .*\n/gm, ""));

    const stdout = await captureStdout(() => runCliCommand(["lint", "demo", "--json"]));
    const parsed = JSON.parse(stdout) as {
      valid: boolean;
      bundleId: string;
      source: string;
      diagnostics: Array<{ file: string; message: string }>;
    };

    expect(process.exitCode).toBe(0);
    expect(parsed.source).toBe("personal");
    expect(parsed.diagnostics.length).toBeGreaterThan(0);
    expect(new Set(parsed.diagnostics.map((d) => d.file))).toEqual(new Set(["my-comp.asset.yaml"]));
    const keys = parsed.diagnostics.map((d) => `${d.file}|${d.message}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("global --no-input", () => {
  test("is accepted by commands that never prompt", async () => {
    await runCliCommand(["init", "hvac", "--from", "smart-factory", "--no-input"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(join(testHome, "templates", "hvac", "hvac.miravo.yaml")).exists()).toBe(
      true,
    );
  });
});

describe("existing catalog verbs", () => {
  test("init --from then add --from materializes the entry plus an overridden model", async () => {
    await runCliCommand(["init", "smart-factory", "--from", "smart-factory"]);
    expect(process.exitCode).toBe(0);

    process.chdir(bundleRoot("smart-factory"));
    await runCliCommand(["models", "add", "centrifugal-pump", "--from", "centrifugal-pump"]);

    expect(process.exitCode).toBe(0);
    expect(await Bun.file(envFile("smart-factory", "smart-factory.miravo.yaml")).exists()).toBe(
      true,
    );
    expect(await Bun.file(envFile("smart-factory", "centrifugal-pump.asset.yaml")).exists()).toBe(
      true,
    );
  });
});

describe("miravo templates remove", () => {
  test("removes a personal env folder so subsequent list omits it", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);
    expect(await pathExists(bundleRoot("packaging-line"))).toBe(true);

    await runCliCommand(["templates", "remove", "packaging-line", "--yes"]);

    expect(process.exitCode).toBe(0);
    expect(await pathExists(bundleRoot("packaging-line"))).toBe(false);

    const stdout = await captureStdout(() => runCliCommand(["templates", "list", "--json"]));
    const parsed = JSON.parse(stdout) as Array<{ id: string }>;
    expect(parsed.some((entry) => entry.id === "packaging-line")).toBe(false);
  });

  test("removes an absolute env path when ids collide across sources", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);
    const personalRoot = bundleRoot("packaging-line");
    const cwdRoot = join(workDir, "packaging-line");
    await mkdir(cwdRoot, { recursive: true });
    process.chdir(cwdRoot);
    await runCliCommand(["init"]);
    expect(process.exitCode).toBe(0);

    await runCliCommand(["templates", "remove", "packaging-line", "--yes"]);
    expect(process.exitCode).not.toBe(0);
    expect(await pathExists(personalRoot)).toBe(true);

    process.exitCode = 0;
    await runCliCommand(["templates", "remove", personalRoot, "--yes"]);

    expect(process.exitCode).toBe(0);
    expect(await pathExists(personalRoot)).toBe(false);
    expect(await pathExists(join(cwdRoot, "packaging-line.miravo.yaml"))).toBe(true);
  });

  test("refuses to remove a built-in factory", async () => {
    await runCliCommand(["templates", "remove", "smart-factory", "--yes"]);

    expect(process.exitCode).not.toBe(0);
  });

  test("errors with not found for a missing factory id", async () => {
    const stderr = await captureStderr(() =>
      runCliCommand(["templates", "remove", "no-such-env", "--yes", "--json"]),
    );

    expect(process.exitCode).not.toBe(0);
    const parsed = JSON.parse(stderr) as { error: { message: string } };
    expect(parsed.error.message.toLowerCase()).toContain("not found");
  });

  test("--purge-state deletes the state file alongside the env folder", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);
    const stateFilePath = await writeStateFileForEnv("packaging-line");

    await runCliCommand(["templates", "remove", "packaging-line", "--yes", "--purge-state"]);

    expect(process.exitCode).toBe(0);
    expect(await pathExists(bundleRoot("packaging-line"))).toBe(false);
    expect(await pathExists(stateFilePath)).toBe(false);
  });

  test("preserves the state file by default (no --purge-state)", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);
    const stateFilePath = await writeStateFileForEnv("packaging-line");

    await runCliCommand(["templates", "remove", "packaging-line", "--yes"]);

    expect(process.exitCode).toBe(0);
    expect(await pathExists(bundleRoot("packaging-line"))).toBe(false);
    expect(await pathExists(stateFilePath)).toBe(true);
  });

  test("without --yes refuses non-interactive removal and leaves the env intact", async () => {
    await runCliCommand(["init", "packaging-line"]);
    expect(process.exitCode).toBe(0);

    await runCliCommand(["templates", "remove", "packaging-line"]);

    expect(process.exitCode).not.toBe(0);
    expect(await pathExists(bundleRoot("packaging-line"))).toBe(true);
  });
});

async function writeStateFileForEnv(bundleId: string): Promise<string> {
  const stateDir = join(testHome, "state");
  await mkdir(stateDir, { recursive: true });
  const stateFilePath = join(stateDir, `${bundleId}.json`);
  await Bun.write(
    stateFilePath,
    JSON.stringify(
      {
        version: 4,
        savedAt: new Date().toISOString(),
        factoryName: bundleId,
        models: [],
        assets: [],
        templates: [],
        adapters: [],
      },
      null,
      2,
    ),
  );
  return stateFilePath;
}

async function makeNamespaceSource(): Promise<void> {
  await runCliCommand(["init", "cnc-line", "--from", "smart-factory"]);
  await runCliCommand([
    "models",
    "add",
    "centrifugal-pump",
    "--in",
    "cnc-line",
    "--from",
    "centrifugal-pump",
  ]);
  await mkdir(join(testHome, "templates", "acme"), { recursive: true });
  await rename(
    join(testHome, "templates", "cnc-line"),
    join(testHome, "templates", "acme", "cnc-line"),
  );
  process.exitCode = 0;
}

function envFile(bundleId: string, fileName: string): string {
  return join(bundleRoot(bundleId), fileName);
}

function bundleRoot(bundleId: string): string {
  return join(testHome, "templates", bundleId);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const originalWrite = process.stdout.write.bind(process.stdout);
  let output = "";
  process.stdout.write = ((chunk: unknown) => {
    output += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    await fn();
    return output;
  } finally {
    process.stdout.write = originalWrite;
  }
}
