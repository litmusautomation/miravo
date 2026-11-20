import { afterEach, beforeEach, expect, test } from "bun:test";
import { createEventBus, type Engine } from "@miravo/core";
import { configureLogger, lockLogger, unlockLogger } from "../../logger.ts";
import { subscribeToEvents } from "./events.ts";

beforeEach(() => {
  unlockLogger();
});

afterEach(() => {
  configureLogger({ quiet: true });
  lockLogger();
});

test("an engine error prints its message once, with its context", () => {
  const bus = createEventBus();
  const unsubscribe = subscribeToEvents({ bus } as unknown as Engine, new Map());
  configureLogger({ plain: true });
  const lines: string[] = [];
  const originalWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: unknown) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    bus.emit("engine:error", { error: new Error("tick failed"), context: "tick=4" });
  } finally {
    process.stderr.write = originalWrite;
    unsubscribe();
  }

  expect(lines.join("")).toBe('error Engine: tick failed {"context":"tick=4"}\n');
});
