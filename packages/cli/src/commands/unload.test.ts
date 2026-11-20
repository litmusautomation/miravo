import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

beforeEach(resetExitCode);

const originalFetch = globalThis.fetch;
const originalStdoutWrite = process.stdout.write;
const originalStderrWrite = process.stderr.write;
const originalStdinTTY = process.stdin.isTTY;
const ADMIN_URL = "http://127.0.0.1:50998";

let posted: unknown[] = [];
let stdout = "";
let stderr = "";

function mockCommands(result: Record<string, unknown>): void {
  posted = [];
  globalThis.fetch = (async (input, init) => {
    const url = String(input);
    if (url.endsWith(`${ADMIN_API_PREFIX}/commands`)) {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json(result);
    }
    throw new Error(`unexpected request: ${url}`);
  }) as typeof fetch;
}

beforeEach(() => {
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
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
  Object.defineProperty(process.stdin, "isTTY", { value: originalStdinTTY, configurable: true });
  resetExitCode();
});

describe("miravo unload", () => {
  test("sends unloadTemplate with the template id and prints the result", async () => {
    mockCommands({
      success: true,
      command: "unloadTemplate",
      message: 'Unloaded template "Smart Factory" (smart-factory).',
    });

    unlockLogger();
    configureLogger({ plain: true, quiet: false });
    lockLogger();
    try {
      await runCliCommand(["unload", "smart-factory", "--yes", "--admin-url", ADMIN_URL]);
    } finally {
      unlockLogger();
      configureLogger({ quiet: true });
      lockLogger();
    }

    expect(posted).toEqual([{ type: "unloadTemplate", templateId: "smart-factory" }]);
    expect(process.exitCode).toBe(0);
    expect(stdout).toContain('Unloaded template "Smart Factory" (smart-factory).');
  });

  test("--json prints the command result", async () => {
    mockCommands({ success: true, command: "unloadTemplate", message: "Unloaded." });

    await runCliCommand(["unload", "smart-factory", "--yes", "--json", "--admin-url", ADMIN_URL]);

    expect(JSON.parse(stdout)).toEqual({
      success: true,
      command: "unloadTemplate",
      message: "Unloaded.",
    });
  });

  test("a template that is not loaded is a domain error (exit 3) with the loaded list", async () => {
    mockCommands({
      success: false,
      command: "unloadTemplate",
      message: "Template 'nope' is not loaded.",
      error: "Loaded templates: smart-factory",
    });

    await runCliCommand(["unload", "nope", "--yes", "--admin-url", ADMIN_URL]);

    expect(process.exitCode).toBe(3);
    expect(stderr).toContain("error: template 'nope' is not loaded");
    expect(stderr).toContain("fix: loaded templates: smart-factory");
  });

  test("requires --yes when stdin is not a TTY and sends nothing", async () => {
    mockCommands({ success: true, command: "unloadTemplate", message: "x" });
    Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });

    await runCliCommand(["unload", "smart-factory", "--admin-url", ADMIN_URL]);

    expect(posted).toEqual([]);
    expect(process.exitCode).toBe(1);
    expect(stderr).toContain("--yes");
  });
});
