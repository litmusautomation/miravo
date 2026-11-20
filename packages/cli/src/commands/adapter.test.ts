import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalFetch = globalThis.fetch;

const tag = {
  asset: "pump-001",
  browsePath: "area/line/pump-001",
  member: "flow",
  model: "pump",
  dataType: "Double",
  access: "read",
  kind: "variable",
  protocols: {
    modbus: { address: 0, count: 2 },
    mqtt: { topic: "factory/flow" },
    opcua: { nodeId: "ns=1;s=flow" },
  },
};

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

describe("miravo adapter inspect", () => {
  test("JSON contains only the requested protocol mapping", async () => {
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (url.endsWith(`${ADMIN_API_PREFIX}/manifest`)) {
        return Response.json({
          generatedAt: new Date().toISOString(),
          protocols: {},
          tags: [tag],
          summary: { totalTags: 1, totalAssets: 1, enabledProtocols: [] },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const stdout = await captureStdout(() =>
      runCliCommand([
        "adapter",
        "inspect",
        "modbus",
        "--json",
        "--admin-url",
        "http://127.0.0.1:8080",
      ]),
    );

    expect(process.exitCode).toBe(0);
    const tags = JSON.parse(stdout) as Array<{ protocols: Record<string, unknown> }>;
    expect(tags[0]?.protocols).toEqual({ modbus: tag.protocols.modbus });
  });
});
