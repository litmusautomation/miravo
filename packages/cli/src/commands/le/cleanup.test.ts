import { afterEach, beforeEach, expect, test } from "bun:test";
import { captureStderr, resetExitCode, runCliCommand, withEnvVar } from "../cli-test-setup.ts";

beforeEach(resetExitCode);
afterEach(resetExitCode);

function runCleanup(extra: string[]): Promise<void> {
  return withEnvVar("LITMUS_EDGE_API_TOKEN", "token", () =>
    runCliCommand(["le", "cleanup", "--le-hostname", "le.example.local", ...extra]),
  );
}

test("le cleanup rejects invalid --scope values", async () => {
  const stderr = await captureStderr(() => runCleanup(["--all-managed", "--scope", "foo,bar"]));

  expect(process.exitCode).toBe(1);
  expect(stderr).toContain("invalid --scope value(s): foo, bar");
});

test("le cleanup requires --template or --all-managed", async () => {
  const stderr = await captureStderr(() => runCleanup([]));

  expect(process.exitCode).toBe(1);
  expect(stderr).toContain("provide --template or use --all-managed");
});
