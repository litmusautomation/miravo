import { describe, expect, test } from "bun:test";
import type { Engine } from "@miravo/core";
import { startupError, waitForStartup } from "./readiness.ts";

describe("startupError sanitization", () => {
  test("redacts username-only and password userinfo in URLs", () => {
    const result = startupError(
      new Error("failed mqtt://myuser@broker.local:1883 and tcp://alice:s3cret@host/path"),
    );
    expect(result.message).toContain("[redacted]");
    expect(result.message).not.toContain("myuser");
    expect(result.message).not.toContain("alice");
    expect(result.message).not.toContain("s3cret");
    expect(result.message).toContain("broker.local");
    expect(result.message).toContain("host/path");
  });

  test("still masks short env secrets", () => {
    const previous = Bun.env["TEST_PASSWORD"];
    Bun.env["TEST_PASSWORD"] = "xy";
    try {
      const result = startupError(new Error("auth failed xy for mqtt://host/path"));
      expect(result.message).not.toContain(" xy ");
      expect(result.message).toContain("[redacted]");
    } finally {
      if (previous === undefined) delete Bun.env["TEST_PASSWORD"];
      else Bun.env["TEST_PASSWORD"] = previous;
    }
  });
});

describe("waitForStartup pending gate", () => {
  function createEngine(pending: { current: boolean }): Engine {
    return {
      getMetrics: () => ({
        core: { tickCount: 1, state: "running" as const },
        adapters: [{ name: "mqtt", metrics: { connected: true } }],
      }),
      getAvailableAdapters: () => [
        { name: "mqtt", enabled: true, pending: pending.current, config: {} },
      ],
    } as unknown as Engine;
  }

  test("waits for a pending adapter and succeeds once pending clears", async () => {
    const pending = { current: true };
    const engine = createEngine(pending);
    const started = Date.now();
    setTimeout(() => {
      pending.current = false;
    }, 150);
    await waitForStartup(engine, performance.now() + 5_000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(120);
  }, 5_000);

  test("times out while an adapter stays pending", async () => {
    const pending = { current: true };
    const engine = createEngine(pending);
    await expect(waitForStartup(engine, performance.now() + 300)).rejects.toThrow(
      "Startup timed out waiting for engine ticks",
    );
  }, 5_000);
});
