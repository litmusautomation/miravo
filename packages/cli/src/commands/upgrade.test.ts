import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIRAVO_VERSION } from "@miravo/shared";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";
import { INSTALL_PS1_URL, INSTALL_URL } from "./upgrade.ts";

const originalFetch = globalThis.fetch;
const originalSpawn = Bun.spawn;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;

let spawned: string[][] = [];
let testHome = "";
const originalHome = Bun.env["MIRAVO_HOME"];

let stdout = "";
let stderr = "";

function mockDistTags(latest: string): void {
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes("/dist-tags")) return Response.json({ latest });
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
}

function mockRegistryDown(): void {
  globalThis.fetch = (async () => {
    throw new Error("network unreachable");
  }) as unknown as typeof fetch;
}

beforeEach(async () => {
  testHome = await mkdtemp(join(tmpdir(), "miravo-upgrade-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
  resetExitCode();
  stdout = "";
  stderr = "";
  // Never let a test reach the real installer: it replaces this machine's binary.
  spawned = [];
  Bun.spawn = ((options: { cmd: string[] }) => {
    spawned.push(options.cmd);
    return { exited: Promise.resolve(0) };
  }) as unknown as typeof Bun.spawn;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stderr.write;
  unlockLogger();
  configureLogger({ plain: true, quiet: false });
  lockLogger();
});

afterEach(() => {
  if (originalHome === undefined) delete Bun.env["MIRAVO_HOME"];
  else Bun.env["MIRAVO_HOME"] = originalHome;
  globalThis.fetch = originalFetch;
  Bun.spawn = originalSpawn;
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
  unlockLogger();
  configureLogger({ quiet: true });
  lockLogger();
  resetExitCode();
});

describe("miravo upgrade", () => {
  test("--check --json reports no upgrade when the registry matches the installed version", async () => {
    mockDistTags(MIRAVO_VERSION);

    await runCliCommand(["upgrade", "--check", "--json"]);

    expect(JSON.parse(stdout)).toMatchObject({
      currentVersion: MIRAVO_VERSION,
      latestVersion: MIRAVO_VERSION,
      upgradeAvailable: false,
    });
    expect(process.exitCode).toBe(0);
  });

  test("--check --json reports an available upgrade for an agent to act on", async () => {
    mockDistTags("99.1.0");

    await runCliCommand(["upgrade", "--check", "--json"]);

    const payload = JSON.parse(stdout);
    expect(payload.upgradeAvailable).toBe(true);
    expect(payload.latestVersion).toBe("99.1.0");
    expect(payload.currentVersion).toBe(MIRAVO_VERSION);
    expect(process.exitCode).toBe(0);
  });

  test("--check survives an unreachable registry instead of failing the session", async () => {
    mockRegistryDown();

    await runCliCommand(["upgrade", "--check", "--json"]);

    expect(JSON.parse(stdout)).toMatchObject({
      latestVersion: null,
      upgradeAvailable: false,
    });
    expect(process.exitCode).toBe(0);
  });

  test("upgrading runs the platform installer once, pinned to the new version", async () => {
    mockDistTags("99.1.0");

    await runCliCommand(["upgrade"]);

    expect(spawned).toHaveLength(1);
    const command = spawned[0]?.join(" ") ?? "";
    expect(command).toContain("99.1.0");
    expect(command).toContain(process.platform === "win32" ? INSTALL_PS1_URL : INSTALL_URL);
    expect(process.exitCode).toBe(0);
  });

  test("--check never runs the installer", async () => {
    mockDistTags("99.1.0");

    await runCliCommand(["upgrade", "--check"]);

    expect(spawned).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  test("--to rejects a value that is not a release", async () => {
    mockDistTags(MIRAVO_VERSION);

    await runCliCommand(["upgrade", "--to", "latest"]);

    expect(stderr).toContain("invalid version 'latest'");
    expect(stderr).toContain("pass a published version");
    expect(process.exitCode).not.toBe(0);
  });
});
