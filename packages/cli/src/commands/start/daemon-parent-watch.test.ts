import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeDetachedRuntime } from "../../lib/detached-runtime.ts";
import { watchDaemonParent } from "./daemon-parent-watch.ts";

const DEAD_PID = 1_073_741_824;
let testHome = "";
let stop: (() => void) | undefined;

afterEach(async () => {
  stop?.();
  stop = undefined;
  delete Bun.env["MIRAVO_HOME"];
  if (testHome) await rm(testHome, { recursive: true, force: true });
  testHome = "";
});

async function setup(): Promise<void> {
  testHome = await mkdtemp(join(tmpdir(), "miravo-parent-watch-"));
  Bun.env["MIRAVO_HOME"] = testHome;
}

const record = (processId: string) => ({
  pid: process.pid,
  adminPort: 8080,
  adminHost: "127.0.0.1",
  processId,
  startedAt: "2026-04-19T10:00:00Z",
});

describe("watchDaemonParent", () => {
  test("fires when the parent is dead and the pointer is not ours", async () => {
    await setup();
    let lost = 0;
    stop = watchDaemonParent({
      parentPid: DEAD_PID,
      processId: "child-1",
      onParentLost: () => {
        lost++;
      },
      intervalMs: 5,
    });
    await Bun.sleep(60);
    expect(lost).toBe(1);
  });

  test("stays quiet once the pointer names this child, even after the parent dies", async () => {
    await setup();
    await writeDetachedRuntime(record("child-1"));
    let lost = 0;
    stop = watchDaemonParent({
      parentPid: DEAD_PID,
      processId: "child-1",
      onParentLost: () => {
        lost++;
      },
      intervalMs: 5,
    });
    await Bun.sleep(60);
    expect(lost).toBe(0);
  });

  test("a pointer naming another factory does not count as ours", async () => {
    await setup();
    await writeDetachedRuntime(record("someone-else"));
    let lost = 0;
    stop = watchDaemonParent({
      parentPid: DEAD_PID,
      processId: "child-1",
      onParentLost: () => {
        lost++;
      },
      intervalMs: 5,
    });
    await Bun.sleep(60);
    expect(lost).toBe(1);
  });

  test("does nothing while the parent is alive", async () => {
    await setup();
    let lost = 0;
    stop = watchDaemonParent({
      parentPid: process.pid,
      processId: "child-1",
      onParentLost: () => {
        lost++;
      },
      intervalMs: 5,
    });
    await Bun.sleep(60);
    expect(lost).toBe(0);
  });
});
