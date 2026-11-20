import { beforeEach } from "bun:test";
import { handleFatalCliError } from "../lib/cli-errors.ts";
import {
  configLog,
  configureLogger,
  controlLog,
  engineLog,
  faultLog,
  lifecycleLog,
  lockLogger,
  logger,
  mqttLog,
  unlockLogger,
} from "../logger.ts";

const noopReporter = { log() {} };
const allLoggers = [logger, engineLog, mqttLog, configLog, lifecycleLog, faultLog, controlLog];

export function muteAllLoggers(): void {
  process.stderr.write = ((...args: unknown[]) => {
    const callback = args.find((arg) => typeof arg === "function");
    if (typeof callback === "function") {
      (callback as () => void)();
    }
    return true;
  }) as typeof process.stderr.write;
  unlockLogger();
  configureLogger({ quiet: true });
  for (const l of allLoggers) {
    l.level = -999;
    l.setReporters([noopReporter]);
  }
  lockLogger();
}

muteAllLoggers();

beforeEach(() => {
  muteAllLoggers();
});

/** Resets process.exitCode — pass to beforeEach/afterEach in test files. */
export const resetExitCode = () => {
  process.exitCode = 0;
};

/** Creates a program and finds a command by name. */
export async function findCliCommand(name: string) {
  const { createProgram } = await import("../index.ts");
  const program = createProgram();
  const cmd = program.commands.find((c) => c.name() === name);
  return { program, cmd };
}

/**
 * Creates a CLI program with exitOverride, runs parseAsync with the given args,
 * and swallows any Commander exitOverride errors. Tests default to non-TTY so
 * a real terminal never opens Clack prompts and hangs the suite.
 */
export async function runCliCommand(
  args: string[],
  options: { readonly interactive?: boolean } = {},
): Promise<void> {
  const interactive = options.interactive === true;

  await withTTY(interactive, async () => {
    const { createProgram } = await import("../index.ts");
    const program = createProgram();
    program.exitOverride();

    try {
      await program.parseAsync(["node", "miravo", ...args]);
    } catch (error) {
      if (error instanceof Error && error.name === "CommanderError") {
        return;
      }
      handleFatalCliError(error);
    }
  });
}

/** Collects everything written to stderr while `fn` runs (CLI errors go there). */
export async function captureStderr(fn: () => Promise<void>): Promise<string> {
  const originalWrite = process.stderr.write.bind(process.stderr);
  const chunks: string[] = [];
  process.stderr.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await fn();
  } finally {
    process.stderr.write = originalWrite;
  }
  return chunks.join("");
}

/**
 * Saves an env var, sets it to a new value, runs the callback, then restores it.
 */
export async function withEnvVar<T>(
  key: string,
  value: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  const prev = Bun.env[key];
  Bun.env[key] = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) {
      delete Bun.env[key];
    } else {
      Bun.env[key] = prev;
    }
  }
}

async function withTTY<T>(isTTY: boolean, fn: () => T | Promise<T>): Promise<T> {
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");

  Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
  Object.defineProperty(process.stdin, "isTTY", { value: isTTY, configurable: true });

  try {
    return await fn();
  } finally {
    restoreProperty(process.stdout, "isTTY", stdoutDescriptor);
    restoreProperty(process.stdin, "isTTY", stdinDescriptor);
  }
}

function restoreProperty<T extends object, K extends keyof T>(
  target: T,
  key: K,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
    return;
  }

  delete target[key];
}
