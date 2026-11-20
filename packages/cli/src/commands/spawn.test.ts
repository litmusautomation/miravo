import { afterEach, beforeEach, expect, test } from "bun:test";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { captureStderr, resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;
const ADMIN_URL = "http://127.0.0.1:8080";
let posted: unknown[] = [];

beforeEach(() => {
  resetExitCode();
  resetAdminClientStateForTest();
  Bun.env["MIRAVO_ADMIN_PASSWORD"] = "test-password";
  posted = [];
  globalThis.fetch = (async (input, init) => {
    if (String(input).endsWith(`${ADMIN_API_PREFIX}/commands`)) {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ success: true, command: "spawn", message: "Spawned." });
    }
    throw new Error(`Unexpected fetch: ${String(input)}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  resetAdminClientStateForTest();
  resetExitCode();
});

test("spawn posts the model, count, prefix and protocol scope", async () => {
  await runCliCommand([
    ...["spawn", "centrifugal-pump", "--prefix", "line-a", "-c", "5"],
    ...["--protocols", "mqtt,opcua,mqtt", "--admin-url", ADMIN_URL],
  ]);

  expect(process.exitCode).toBe(0);
  expect(posted).toEqual([
    {
      type: "spawn",
      model: "centrifugal-pump",
      count: 5,
      assetPrefix: "line-a",
      protocolScope: ["mqtt", "opcua"],
    },
  ]);
});

test("spawn refuses --id with --prefix and sends nothing", async () => {
  const stderr = await captureStderr(() =>
    runCliCommand(["spawn", "pump", "--id", "a", "--prefix", "b", "--admin-url", ADMIN_URL]),
  );

  expect(process.exitCode).toBe(1);
  expect(posted).toEqual([]);
  expect(stderr).toContain("cannot combine --id");
});
