import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MIRAVO_VERSION } from "@miravo/shared";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;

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

beforeEach(() => {
  resetExitCode();
  stdout = "";
  stderr = "";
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
  globalThis.fetch = originalFetch;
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

  test("an npm install is told to upgrade through npm, and no installer runs", async () => {
    mockDistTags("99.1.0");

    await runCliCommand(["upgrade"]);

    expect(stderr).toContain("installed from npm");
    expect(stderr).toContain("npm install -g @litmusio/miravo@99.1.0");
    expect(process.exitCode).not.toBe(0);
  });

  test("--to rejects a value that is not a release", async () => {
    mockDistTags(MIRAVO_VERSION);

    await runCliCommand(["upgrade", "--to", "latest"]);

    expect(stderr).toContain("invalid version 'latest'");
    expect(stderr).toContain("pass a published version");
    expect(process.exitCode).not.toBe(0);
  });
});
