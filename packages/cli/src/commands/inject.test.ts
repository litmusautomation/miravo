import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine } from "@miravo/core";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { startAdminServer } from "../lib/admin-server.ts";
import { createSessionStore } from "../lib/session-store.ts";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { findCliCommand, resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;

const isolatedHome = mkdtempSync(join(tmpdir(), "miravo-admin-test-"));
const previousHome = Bun.env["MIRAVO_HOME"];
beforeAll(() => {
  Bun.env["MIRAVO_HOME"] = isolatedHome;
});
afterAll(() => {
  if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
  else Bun.env["MIRAVO_HOME"] = previousHome;
  rmSync(isolatedHome, { recursive: true, force: true });
});

async function captureStream(stream: NodeJS.WriteStream, fn: () => Promise<void>): Promise<string> {
  const originalWrite = stream.write.bind(stream);
  let output = "";
  stream.write = ((chunk: unknown) => {
    output += String(chunk);
    return true;
  }) as typeof stream.write;
  try {
    await fn();
    return output;
  } finally {
    stream.write = originalWrite;
  }
}

beforeEach(() => {
  resetExitCode();
  resetAdminClientStateForTest();
  Bun.env["MIRAVO_ADMIN_PASSWORD"] = "test-password";
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  resetAdminClientStateForTest();
  resetExitCode();
});

describe("miravo inject", () => {
  for (const precursor of [true, false]) {
    test(`--gradual ${precursor ? "starts the declared precursor" : "rejects a fault without a precursor"} through the admin API`, async () => {
      unlockLogger();
      configureLogger({ plain: true });
      lockLogger();
      const engine = createEngine({
        factoryName: "inject-test",
        seed: 1,
        tickIntervalMs: 1000,
        timeMultiplier: 10,
        persistence: { enabled: false },
      });
      engine.runtime.registerModel({
        schema_version: "2",
        model: { name: "pump" },
        members: {
          vibration: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            generator: { type: "step", values: [100], interval: 1 },
          },
        },
        faults: [
          {
            name: "bearing",
            trigger: { rate_per_hour: 0 },
            effects: { vibration: { offset: 80 } },
            ...(precursor
              ? { precursor: { duration_s: 100, effects: { vibration: { offset: 40 } } } }
              : {}),
          },
        ],
      });
      const [asset] = engine.runtime.spawn("pump", 1);
      if (!asset) throw new Error("asset missing");
      const server = startAdminServer({
        engine,
        network: { host: "127.0.0.1", port: 0, tickIntervalMs: 1000 },
        protocols: { getLastTickProgressAt: () => performance.now() },
        ws: { bus: engine.bus },
        auth: {
          verifyPassword: async () => true,
          isDefaultPassword: false,
          sessionStore: createSessionStore(),
          changePassword: async () => {},
          anonymousMode: true,
        },
      });
      try {
        const args = ["inject", asset.id, "bearing", "--gradual", "--admin-url", server.endpoint];
        let stdout = "";
        const stderr = await captureStream(process.stderr, async () => {
          stdout = await captureStream(process.stdout, () => runCliCommand(args));
        });
        expect(asset.activeFaults.size).toBe(0);
        if (precursor) {
          expect(process.exitCode).toBe(0);
          expect(stderr).toBe("");
          expect(stdout).toContain("Started precursor");
          expect(stdout).toContain("100 s simulated (~10 s at 10x)");
          const repeated = await captureStream(process.stdout, () => runCliCommand(args));
          expect(process.exitCode).toBe(0);
          expect(repeated).toContain("already running");
        } else {
          expect(process.exitCode).toBe(3);
          expect(stdout).toBe("");
          expect(stderr).toContain('error: fault "bearing" has no precursor');
          expect(stderr).toContain("fix: add a 'precursor' block");
          expect(stderr).toContain(".asset.yaml");
        }
      } finally {
        await server.stop();
      }
    });
  }

  test("sets exit code 1 with invalid admin URL", async () => {
    const { program } = await findCliCommand("inject");
    program.exitOverride();

    try {
      await program.parseAsync([
        "node",
        "miravo",
        "inject",
        "pump-001",
        "cavitation",
        "--admin-url",
        "not-a-url",
      ]);
    } catch {}

    expect(process.exitCode).toBe(1);
  });

  test("requires terminal for interactive mode", async () => {
    const origStdoutTTY = process.stdout.isTTY;
    const origStdinTTY = process.stdin.isTTY;

    try {
      Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
      Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });

      const { program } = await findCliCommand("inject");
      program.exitOverride();

      try {
        await program.parseAsync(["node", "miravo", "inject"]);
      } catch {}

      expect(process.exitCode).toBe(1);
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: origStdoutTTY, configurable: true });
      Object.defineProperty(process.stdin, "isTTY", { value: origStdinTTY, configurable: true });
    }
  });

  test("clear success is written to stdout, not stderr", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
        return Response.json({
          models: [],
          assets: [],
          config: { seed: 1, tickIntervalMs: 1000, timeMultiplier: 1, adapters: [] },
        });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/commands`)) {
        return Response.json({
          success: true,
          command: "clearFault",
          message: "Cleared cavitation on pump-001",
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    let stdout = "";
    const stderr = await captureStream(process.stderr, async () => {
      stdout = await captureStream(process.stdout, () =>
        runCliCommand([
          "inject",
          "pump-001",
          "cavitation",
          "--clear",
          "--admin-url",
          "http://127.0.0.1:8080",
        ]),
      );
    });

    expect(process.exitCode).toBe(0);
    expect(stdout).toContain("Cleared cavitation on pump-001");
    expect(stderr).toBe("");
  });

  test("trigger success states duration, wall-clock time at the current speed, and how to clear", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
        return Response.json({
          models: [],
          assets: [],
          config: { seed: 1, tickIntervalMs: 1000, timeMultiplier: 10, adapters: [] },
        });
      }
      if (url.endsWith(`${ADMIN_API_PREFIX}/commands`)) {
        return Response.json({
          success: true,
          command: "triggerFault",
          message: 'Triggered fault "cavitation" on asset "new-pump-001".',
          data: { fault: "cavitation", durationSeconds: 180, timeMultiplier: 10 },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const stdout = await captureStream(process.stdout, () =>
      runCliCommand([
        "inject",
        "new-pump-001",
        "cavitation",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]),
    );

    expect(process.exitCode).toBe(0);
    expect(stdout).toContain(
      "Injected cavitation on new-pump-001: lasts 180 s simulated (~18 s at 10x). Clear: miravo inject new-pump-001 cavitation --clear --admin-url http://127.0.0.1:8080",
    );
  });

  test("engine-rejected command exits 3 (domain error)", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
        return Response.json({
          models: [],
          assets: [],
          config: { seed: 1, tickIntervalMs: 1000, timeMultiplier: 1, adapters: [] },
        });
      }
      return Response.json({
        success: false,
        command: "triggerFault",
        message: 'Fault "nope" not defined in model "pump".',
        error: "Available faults: cavitation",
      });
    }) as typeof fetch;

    await captureStream(process.stderr, () =>
      runCliCommand(["inject", "pump-001", "nope", "--admin-url", "http://127.0.0.1:8080"]),
    );

    expect(process.exitCode).toBe(3);
  });

  test("clearing a fault that is not active warns and exits 0", async () => {
    unlockLogger();
    configureLogger({ plain: true });
    lockLogger();
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/state`)) {
        return Response.json({
          models: [],
          assets: [],
          config: { seed: 1, tickIntervalMs: 1000, timeMultiplier: 1, adapters: [] },
        });
      }
      return Response.json({
        success: false,
        command: "clearFault",
        message: 'Fault "cavitation" is not active on asset "pump-001".',
        data: { reason: "not_active" },
      });
    }) as typeof fetch;

    await captureStream(process.stderr, () =>
      runCliCommand([
        "inject",
        "pump-001",
        "cavitation",
        "--clear",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]),
    );

    expect(process.exitCode).toBe(0);
  });
});
