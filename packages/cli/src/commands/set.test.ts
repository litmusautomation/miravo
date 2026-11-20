import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;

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

let posted: unknown[] = [];

function mockAdmin(response: unknown): void {
  posted = [];
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith(`${ADMIN_API_PREFIX}/commands`)) {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json(response);
    }
    throw new Error(`Unexpected fetch: ${String(input)}`);
  }) as typeof fetch;
}

beforeEach(() => {
  resetExitCode();
  resetAdminClientStateForTest();
  Bun.env["MIRAVO_ADMIN_PASSWORD"] = "test-password";
  unlockLogger();
  configureLogger({ plain: true });
  lockLogger();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  resetAdminClientStateForTest();
  resetExitCode();
});

describe("miravo set", () => {
  test("posts a setParameter command with a numeric value and prints the engine message", async () => {
    mockAdmin({
      success: true,
      command: "setParameter",
      message: 'Set "rated_rpm" to 3000 on asset "pump-001".',
    });

    const stdout = await captureStream(process.stdout, () =>
      runCliCommand([
        "set",
        "pump-001",
        "rated_rpm",
        "3000",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]),
    );

    expect(posted).toEqual([
      { type: "setParameter", assetId: "pump-001", parameter: "rated_rpm", value: 3000 },
    ]);
    expect(stdout).toContain('Set "rated_rpm" to 3000 on asset "pump-001".');
    expect(process.exitCode).toBe(0);
  });

  test("accepts decimals and negatives after --", async () => {
    mockAdmin({ success: true, command: "setParameter", message: "ok" });

    await captureStream(process.stdout, () =>
      runCliCommand([
        "set",
        "pump-001",
        "setpoint",
        "--admin-url",
        "http://127.0.0.1:8080",
        "--",
        "-2.5",
      ]),
    );

    expect(posted).toEqual([
      { type: "setParameter", assetId: "pump-001", parameter: "setpoint", value: -2.5 },
    ]);
  });

  test("--json prints the engine result", async () => {
    mockAdmin({ success: true, command: "setParameter", message: "ok" });

    const stdout = await captureStream(process.stdout, () =>
      runCliCommand([
        "set",
        "pump-001",
        "rated_rpm",
        "1",
        "--json",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]),
    );

    expect(JSON.parse(stdout)).toMatchObject({ success: true, command: "setParameter" });
  });

  test("engine rejection exits 3 and sends the fix to stderr", async () => {
    mockAdmin({
      success: false,
      command: "setParameter",
      message: 'Parameter "nope" not defined in model "pump".',
      error: "valid numeric parameters: rated_rpm",
    });

    const stderr = await captureStream(process.stderr, () =>
      runCliCommand(["set", "pump-001", "nope", "5", "--admin-url", "http://127.0.0.1:8080"]),
    );

    expect(process.exitCode).toBe(3);
    expect(stderr).toContain("valid numeric parameters: rated_rpm");
  });
});
