import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addTarget, loadTargets } from "../../lib/le/le-targets.ts";
import { configureLogger, lockLogger, unlockLogger } from "../../logger.ts";
import { resetExitCode, runCliCommand } from "../cli-test-setup.ts";

let testHome = "";
let prevMiravoHome: string | undefined;
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  resetExitCode();
  prevMiravoHome = Bun.env["MIRAVO_HOME"];
  testHome = await mkdtemp(join(tmpdir(), "miravo-target-command-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (prevMiravoHome === undefined) {
    delete Bun.env["MIRAVO_HOME"];
  } else {
    Bun.env["MIRAVO_HOME"] = prevMiravoHome;
  }
  resetExitCode();
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
  }
});

describe("miravo le target", () => {
  async function captureStdout<T>(
    fn: () => T | Promise<T>,
  ): Promise<{ calls: unknown[][]; result: T }> {
    const originalWrite = process.stdout.write.bind(process.stdout);
    const calls: unknown[][] = [];
    process.stdout.write = ((...args: unknown[]) => {
      calls.push(args);
      return true;
    }) as typeof process.stdout.write;
    try {
      const result = await fn();
      return { calls, result };
    } finally {
      process.stdout.write = originalWrite;
    }
  }

  test("inspect masks the token by default", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();

    const { calls } = await captureStdout(() => runCliCommand(["le", "target", "inspect", "Prod"]));
    const output = calls.map((call) => call.join(" ")).join("\n");
    expect(output).toContain("Prod");
    expect(output).toContain("••••");
    expect(output).not.toContain("super-secret-token");
  });

  test("inspect --show-token prints full token", async () => {
    const created = await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();

    const { calls } = await captureStdout(() =>
      runCliCommand(["le", "target", "inspect", created.id, "--show-token"]),
    );
    const output = calls.map((call) => call.join(" ")).join("\n");
    expect(output).toContain("super-secret-token");
  });

  test("update resolves by label and updates the target", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });

    await runCliCommand(["le", "target", "update", "Prod", "--hostname", "new.example.local"]);

    const targets = await loadTargets();
    expect(targets[0]?.hostname).toBe("new.example.local");
    expect(process.exitCode).toBe(0);
  });

  test("remove resolves by id and deletes the target", async () => {
    const created = await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });

    await runCliCommand(["le", "target", "remove", created.id, "--yes"]);

    const targets = await loadTargets();
    expect(targets).toHaveLength(0);
    expect(process.exitCode).toBe(0);
  });

  test("add rejects duplicate labels case-insensitively", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le-1.example.local",
      apiToken: "token-1",
      sourceHostname: "miravo.local",
    });

    await runCliCommand([
      "le",
      "target",
      "add",
      "--label",
      "prod",
      "--hostname",
      "le-2.example.local",
      "--source-hostname",
      "miravo.local",
    ]);

    const targets = await loadTargets();
    expect(process.exitCode).toBe(1);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.hostname).toBe("le-1.example.local");
  });

  test("test succeeds for a reachable target", async () => {
    await addTarget({
      integrationId: "litmus-edge",
      label: "Prod",
      hostname: "le.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });
    globalThis.fetch = (async (input) => {
      const url = String(input);
      expect(url).toContain("/sysinfo/devinfo");
      return Response.json({ firmwareVersion: "4.0.10" }, { status: 200 });
    }) as typeof fetch;
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();

    const { calls } = await captureStdout(() => runCliCommand(["le", "target", "test", "Prod"]));
    const output = calls.map((call) => call.join(" ")).join("\n");
    expect(output).toContain("connected");
    expect(output).toContain("v4.0.10");
    expect(process.exitCode).toBe(0);
  });

  test("test fails for unsupported integration ids", async () => {
    await addTarget({
      integrationId: "coming-soon-platform",
      label: "Future",
      hostname: "future.example.local",
      apiToken: "super-secret-token",
      sourceHostname: "miravo.local",
    });

    await runCliCommand(["le", "target", "test", "Future"]);

    expect(process.exitCode).toBe(1);
  });
});
