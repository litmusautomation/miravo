import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DAEMON_PARENT_PID_ENV } from "./daemon-parent-watch.ts";

const DEAD_PID = 1_073_741_824;
const CLI_ENTRY = resolve(import.meta.dir, "..", "..", "index.ts");

let testHome = "";
afterEach(async () => {
  if (testHome) await rm(testHome, { recursive: true, force: true });
  testHome = "";
});

describe("detached child boot", () => {
  test("exits non-zero promptly when the parent dies while an adapter connect is still hanging", async () => {
    testHome = await mkdtemp(join(tmpdir(), "miravo-parent-loss-boot-"));
    const blackhole = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { open() {}, data() {}, close() {} },
    });
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    const adminPort = probe.port;
    await probe.stop(true);
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        CLI_ENTRY,
        ...["start", "--template", "none", "--no-ui", "--no-input", "--name", "boot-loss"],
        ...["--admin-port", String(adminPort), "--mqtt-mode", "external"],
        ...["--mqtt-url", `mqtt://127.0.0.1:${blackhole.port}`],
      ],
      env: {
        ...process.env,
        MIRAVO_HOME: testHome,
        MIRAVO_DAEMON_PROCESS_ID: "boot-loss-process",
        [DAEMON_PARENT_PID_ENV]: String(DEAD_PID),
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const guard = setTimeout(() => child.kill(), 8_000);
    const startedAt = Date.now();

    try {
      const exitCode = await child.exited;
      const elapsedMs = Date.now() - startedAt;
      const output = `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`;

      expect(output).toContain(
        `parent 'miravo start -d' (PID ${DEAD_PID}) exited before recording this factory`,
      );
      expect(exitCode).toBe(1);
      expect(elapsedMs).toBeLessThan(5_000);
      expect(await Bun.file(join(testHome, "detached.json")).exists()).toBe(false);
    } finally {
      clearTimeout(guard);
      blackhole.stop(true);
    }
  }, 15_000);
});
