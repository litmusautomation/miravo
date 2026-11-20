import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { resetExitCode, runCliCommand } from "./cli-test-setup.ts";

async function output(args: string[]): Promise<string> {
  const original = process.stdout.write;
  const chunks: string[] = [];
  process.stdout.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await runCliCommand(args);
  } finally {
    process.stdout.write = original;
  }
  return chunks.join("");
}

afterEach(resetExitCode);

test("probe rejects invalid sampling inputs before discovery and returns one versioned JSON object", async () => {
  for (const args of [
    ["unknown"],
    ["mqtt", "--samples", "0"],
    ["mqtt", "--samples", "1.5"],
    ["mqtt", "--interval-ms", "-1"],
    ["mqtt", "--timeout-ms", "NaN"],
    ["mqtt", "--timeout-ms", "2147483648"],
    ["mqtt", "--admin-url", "not-a-url"],
  ]) {
    resetExitCode();
    const text = await output([
      "probe",
      ...args,
      "--asset",
      "pump-001",
      "--member",
      "pressure",
      "--json",
    ]);
    expect(JSON.parse(text)).toMatchObject({
      schemaVersion: 1,
      results: [],
      outcome: { code: "USAGE", exitCode: 1 },
    });
    expect(process.exitCode).toBe(1);
  }
});

test("all protocols attempt runtime discovery rather than reporting a pending client", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      return new Response(null, { status: 401 });
    },
  });
  try {
    for (const protocol of ["mqtt", "modbus", "opcua", "s7", "sparkplug"]) {
      const text = await output([
        "probe",
        protocol,
        "--asset",
        "pump-001",
        "--member",
        "pressure",
        "--admin-url",
        `http://127.0.0.1:${server.port}`,
        "--json",
      ]);
      expect(JSON.parse(text)).toMatchObject({
        schemaVersion: 1,
        protocol,
        results: [],
        outcome: { code: "CONNECTION_FAILED", exitCode: 2 },
      });
      expect(process.exitCode).toBe(2);
    }
  } finally {
    server.stop(true);
  }
});

test("probe requires member coverage and documents actual observations, defaults and mixed exit ordering", async () => {
  const entrypoint = fileURLToPath(new URL("../index.ts", import.meta.url));
  const missing = Bun.spawn(
    [process.execPath, entrypoint, "probe", "mqtt", "--asset", "pump-001", "--json"],
    { stdout: "pipe", stderr: "pipe", env: { ...Bun.env, CI: "1" } },
  );
  const stderr = await new Response(missing.stderr).text();
  expect(stderr).toContain("--member");
  expect(await missing.exited).toBe(1);
  const child = Bun.spawn([process.execPath, entrypoint, "probe", "--help"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...Bun.env, CI: "1" },
  });
  const help = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  expect(help).toContain("15000");
  expect(help).toContain("1000");
  expect(help).toContain("highest number");
  expect(help).toContain("may be old");
});
