import { afterEach, beforeEach, expect, test } from "bun:test";
import { captureStderr, resetExitCode, runCliCommand } from "./cli-test-setup.ts";

const originalStdoutTTY = process.stdout.isTTY;
const originalStdinTTY = process.stdin.isTTY;

beforeEach(() => {
  resetExitCode();
  Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
  Object.defineProperty(process.stdin, "isTTY", { value: false, configurable: true });
});

afterEach(() => {
  Object.defineProperty(process.stdout, "isTTY", {
    value: originalStdoutTTY,
    configurable: true,
  });
  Object.defineProperty(process.stdin, "isTTY", { value: originalStdinTTY, configurable: true });
  resetExitCode();
});

test.each([
  { args: ["remove", "pump-001"], command: "miravo remove pump-001" },
  { args: ["reset"], command: "miravo reset" },
  { args: ["load", "-t", "smart-factory"], command: "miravo load" },
])("$args.0 requires --yes in non-interactive mode", async ({ args, command }) => {
  const stderr = await captureStderr(() => runCliCommand([...args]));

  expect(process.exitCode).toBe(1);
  expect(stderr).toContain(`confirmation required for '${command}'`);
});
