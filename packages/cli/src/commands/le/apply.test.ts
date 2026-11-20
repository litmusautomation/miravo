import { afterEach, beforeEach, expect, test } from "bun:test";
import { captureStderr, resetExitCode, runCliCommand, withEnvVar } from "../cli-test-setup.ts";

beforeEach(resetExitCode);
afterEach(resetExitCode);

const BASE_ARGS = [
  "le",
  "apply",
  "-t",
  "smart-factory",
  "--source-hostname",
  "10.0.0.1",
  "--le-hostname",
  "le.example.local",
];

function runApply(extra: string[]): Promise<void> {
  return withEnvVar("LITMUS_EDGE_API_TOKEN", "token", () =>
    runCliCommand([...BASE_ARGS, ...extra]),
  );
}

test.each([
  { flag: "--scope", value: "foo,bar", message: "invalid --scope value(s): foo, bar" },
  { flag: "--if-unmanaged", value: "ignore", message: 'invalid --if-unmanaged value "ignore"' },
  { flag: "--protocol", value: "http", message: 'invalid --protocol value "http"' },
])("le apply rejects invalid $flag values", async ({ flag, value, message }) => {
  const stderr = await captureStderr(() => runApply([flag, value]));

  expect(process.exitCode).toBe(1);
  expect(stderr).toContain(message);
});
