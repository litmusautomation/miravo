import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import {
  clearRuntimeLogContext,
  configureLogger,
  engineLog,
  isJsonLogFormat,
  isPlain,
  isQuiet,
  lockLogger,
  logger,
  parseLogFormat,
  setRuntimeLogContext,
  unlockLogger,
  writeOutput,
} from "./logger.ts";

beforeEach(() => {
  unlockLogger();
});

afterEach(() => {
  configureLogger({ quiet: true });
  lockLogger();
  process.exitCode = 0;
});

async function captureStreamWrites<T>(
  stream: "stdout" | "stderr",
  fn: () => T | Promise<T>,
): Promise<{ calls: unknown[][]; result: T }> {
  const target = stream === "stdout" ? process.stdout : process.stderr;
  const originalWrite = target.write.bind(target);
  const calls: unknown[][] = [];
  target.write = ((...args: unknown[]) => {
    calls.push(args);
    return true;
  }) as typeof target.write;
  try {
    const result = await fn();
    return { calls, result };
  } finally {
    target.write = originalWrite;
  }
}

describe("configureLogger", () => {
  test("--quiet trumps --verbose", () => {
    configureLogger({ verbose: true, quiet: true });
    expect(logger.level).toBe(0);
    expect(isQuiet()).toBe(true);
  });

  test("--verbose sets debug level", () => {
    configureLogger({ verbose: true });
    expect(logger.level).toBe(4);
    expect(isQuiet()).toBe(false);
  });

  test("default sets info level", () => {
    configureLogger({});
    expect(logger.level).toBe(3);
    expect(isQuiet()).toBe(false);
  });

  test("--verbose after --quiet restores output", () => {
    configureLogger({ quiet: true });
    expect(isQuiet()).toBe(true);
    configureLogger({ verbose: true });
    expect(isQuiet()).toBe(false);
  });

  test("--plain enables plain output mode", () => {
    configureLogger({ plain: true });
    expect(isPlain()).toBe(true);
  });

  test("parseLogFormat accepts pretty and json", () => {
    expect(parseLogFormat("pretty")).toBe("pretty");
    expect(parseLogFormat("json")).toBe("json");
  });

  test("parseLogFormat rejects invalid values", () => {
    expect(() => parseLogFormat("yaml")).toThrow(MiravoError);

    let captured: MiravoError | undefined;
    try {
      parseLogFormat("yaml");
    } catch (error) {
      if (error instanceof MiravoError) captured = error;
    }
    expect(captured?.fix).toContain("--log-format pretty");
  });

  test("logFormat json enables JSON reporter mode", () => {
    configureLogger({ logFormat: "json" });
    expect(isJsonLogFormat()).toBe(true);
  });

  test("json mode emits one-line JSON with context metadata", async () => {
    const { calls } = await captureStreamWrites("stderr", () => {
      setRuntimeLogContext({ factoryName: "test-sim", processId: "run-123" });
      try {
        configureLogger({ logFormat: "json", verbose: true });
        engineLog.error("publish failed", new Error("boom"));
      } finally {
        clearRuntimeLogContext();
      }
    });

    expect(calls.length).toBeGreaterThan(0);
    const line = String(calls[0]?.[0] ?? "");
    const parsed = JSON.parse(line) as {
      ts: string;
      level: string;
      tag?: string;
      message: string;
      factoryName?: string;
      processId?: string;
      error?: { message?: string };
    };
    expect(typeof parsed.ts).toBe("string");
    expect(parsed.level).toBe("error");
    expect(parsed.tag).toBe("engine");
    expect(parsed.message).toContain("publish failed");
    expect(parsed.factoryName).toBe("test-sim");
    expect(parsed.processId).toBe("run-123");
    expect(parsed.error?.message).toBe("boom");
  });

  test("json mode falls back when metadata is unserializable", async () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;

    const { calls } = await captureStreamWrites("stderr", () => {
      configureLogger({ logFormat: "json", verbose: true });
      engineLog.error("circular metadata", circular);
    });

    expect(calls.length).toBeGreaterThan(0);
    const line = String(calls[0]?.[0] ?? "");
    const parsed = JSON.parse(line) as { message: string; metadata?: string };
    expect(parsed.message).toContain("circular metadata");
    expect(parsed.metadata).toBe("[unserializable]");
  });

  test("writeOutput strips ANSI in plain mode", async () => {
    const { calls } = await captureStreamWrites("stdout", () => {
      configureLogger({ plain: true });
      writeOutput("\x1b[31mred\x1b[39m");
    });

    expect(calls.length).toBe(1);
    expect(calls[0]).toEqual(["red\n"]);
  });

  test("writeOutput is suppressed by --quiet even in plain mode", async () => {
    const { calls } = await captureStreamWrites("stdout", () => {
      configureLogger({ quiet: true, plain: true });
      writeOutput("hidden");
    });

    expect(calls.length).toBe(0);
  });

  test("--quiet still emits error logs", async () => {
    const { calls } = await captureStreamWrites("stderr", () => {
      configureLogger({ quiet: true, logFormat: "json" });
      engineLog.error("still visible");
    });

    expect(calls.length).toBeGreaterThan(0);
    const line = String(calls[0]?.[0] ?? "");
    const parsed = JSON.parse(line) as { level: string; message: string };
    expect(parsed.level).toBe("error");
    expect(parsed.message).toContain("still visible");
  });
});
