import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, stat, utimes } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDetachedRuntimeLock } from "./startup-lock.ts";

let testHome: string;

afterEach(async () => {
  delete Bun.env["MIRAVO_HOME"];
  await rm(testHome, { recursive: true, force: true });
});

async function setupTestHome(): Promise<void> {
  testHome = await mkdtemp(join(tmpdir(), "miravo-startup-lock-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
}

const lockPath = (gen: number): string => join(testHome, `detached.lock.${gen}`);

async function lockFiles(): Promise<string[]> {
  return (await readdir(testHome)).filter((name) => name.startsWith("detached.lock")).sort();
}

async function ageLock(gen: number, ms: number): Promise<void> {
  const old = new Date(Date.now() - ms);
  await utimes(lockPath(gen), old, old);
}

function foreignLock(overrides: Partial<{ token: string; pid: number; hostname: string }> = {}) {
  return JSON.stringify({
    token: "foreign-token",
    pid: 4242,
    hostname: "other-host",
    createdAt: "2026-10-10T10:00:00Z",
    ...overrides,
  });
}

describe("startup lock lease", () => {
  test("rejects a second startup while the lock is held, then frees it on release", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock();
    expect(await lockFiles()).toEqual(["detached.lock.1"]);

    await expect(acquireDetachedRuntimeLock()).rejects.toThrow(
      `Miravo startup already in progress on host '${hostname()}' (PID ${process.pid}).`,
    );
    await lock.release();

    const next = await acquireDetachedRuntimeLock();
    expect(await lockFiles()).toEqual(["detached.lock.2"]);
    await next.release();
  });

  test("a fresh lock from another host and pid is held, whatever the local PID table says", async () => {
    await setupTestHome();
    await Bun.write(lockPath(7), foreignLock());

    const error = await acquireDetachedRuntimeLock().catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      "Miravo startup already in progress on host 'other-host' (PID 4242).",
    );
    expect((error as { fix: string }).fix).toMatch(/becomes stale in ~\d+s/);
    expect(await Bun.file(lockPath(7)).text()).toBe(foreignLock());
    expect(await lockFiles()).toEqual(["detached.lock.7"]);
  });

  test("a fresh lock naming this host and a dead PID is still held (no PID liveness check)", async () => {
    await setupTestHome();
    await Bun.write(lockPath(1), foreignLock({ pid: 1_073_741_824, hostname: hostname() }));

    await expect(acquireDetachedRuntimeLock()).rejects.toThrow("startup already in progress");
  });

  test("a lapsed lock written by another host is never reclaimed and fails closed", async () => {
    await setupTestHome();
    await Bun.write(lockPath(3), foreignLock());
    await ageLock(3, 600_000);

    const error = await acquireDetachedRuntimeLock().catch((e: unknown) => e);

    expect((error as Error).message).toBe(
      `Startup lock ${lockPath(3)} was written by host 'other-host' (PID 4242).`,
    );
    expect((error as { fix: string }).fix).toContain("MIRAVO_HOME must not be shared");
    expect(await lockFiles()).toEqual(["detached.lock.3"]);
  });

  test("a lock another host released (epoch mtime) is free to take", async () => {
    await setupTestHome();
    await Bun.write(lockPath(3), foreignLock());
    await utimes(lockPath(3), 0, 0);

    const lock = await acquireDetachedRuntimeLock();

    expect(await lockFiles()).toEqual(["detached.lock.4"]);
    await lock.release();
  });

  test("acquire sweeps orphaned acquisition temp files older than the stale window, keeping fresh ones", async () => {
    await setupTestHome();
    const orphan = join(testHome, "detached.lock.5.dead-token.tmp");
    const inFlight = join(testHome, "detached.lock.5.live-token.tmp");
    await Bun.write(orphan, "{}");
    await Bun.write(inFlight, "{}");
    const old = new Date(Date.now() - 60_000);
    await utimes(orphan, old, old);

    const lock = await acquireDetachedRuntimeLock();

    expect(await Bun.file(orphan).exists()).toBe(false);
    expect(await Bun.file(inFlight).exists()).toBe(true);
    await lock.release();
  });

  test("a stale top generation is replaced by top+1 and the lower generations are removed", async () => {
    await setupTestHome();
    await Bun.write(lockPath(2), foreignLock({ token: "older" }));
    await Bun.write(lockPath(3), foreignLock({ hostname: hostname() }));
    await ageLock(3, 60_000);

    const lock = await acquireDetachedRuntimeLock();

    expect(await lockFiles()).toEqual(["detached.lock.4"]);
    expect(await Bun.file(lockPath(4)).text()).not.toContain("foreign-token");
    await lock.release();
    expect(await lockFiles()).toEqual(["detached.lock.4"]);
  });

  test("two concurrent acquirers of one stale lock: exactly one wins, the other sees it held", async () => {
    await setupTestHome();
    await Bun.write(lockPath(3), foreignLock({ hostname: hostname() }));
    await ageLock(3, 60_000);

    const results = await Promise.allSettled([
      acquireDetachedRuntimeLock(),
      acquireDetachedRuntimeLock(),
    ]);

    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason.message).toContain(
      "startup already in progress",
    );
    expect(await lockFiles()).toEqual(["detached.lock.4"]);
    await (won[0] as PromiseFulfilledResult<{ release(): Promise<void> }>).value.release();
  });

  test("a renewing owner keeps its lock past the stale window", async () => {
    await setupTestHome();
    const window = { renewMs: 20, staleMs: 300 };
    const lock = await acquireDetachedRuntimeLock(window);

    await Bun.sleep(700);

    await expect(acquireDetachedRuntimeLock(window)).rejects.toThrow("startup already in progress");
    await lock.release();
  });

  test("a superseded owner's late release never touches a newer starter's lock", async () => {
    await setupTestHome();
    const stalled = await acquireDetachedRuntimeLock();
    await ageLock(1, 60_000);
    const second = await acquireDetachedRuntimeLock();
    await second.release();
    const third = await acquireDetachedRuntimeLock();

    await stalled.release();

    expect(await lockFiles()).toEqual(["detached.lock.3"]);
    await third.assertHeld();
    await expect(acquireDetachedRuntimeLock()).rejects.toThrow("startup already in progress");
    await third.release();
  });
});

describe("startup lock fencing", () => {
  test("assertHeld passes for the owner and throws once a higher generation exists", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock();
    await lock.assertHeld();

    await Bun.write(lockPath(2), foreignLock());

    const error = await lock.assertHeld().catch((e: unknown) => e);
    expect((error as Error).message).toContain("startup lock was lost");
    expect((error as { fix: string }).fix).toContain(`${testHome}/detached.lock.*`);
    await lock.release();
    expect(await lockFiles()).toEqual(["detached.lock.1", "detached.lock.2"]);
    expect(await Bun.file(lockPath(2)).text()).toBe(foreignLock());
  });

  test("assertHeld rejects an already-expired lease even when nobody replaced it", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock();
    await ageLock(1, 60_000);

    await expect(lock.assertHeld()).rejects.toThrow("startup lock was lost");
    await lock.release();
  });

  test("assertHeld renews the lease on success", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock();
    await ageLock(1, 20_000);

    await lock.assertHeld();

    expect(Date.now() - (await stat(lockPath(1))).mtimeMs).toBeLessThan(5_000);
    await lock.release();
  });

  test("assertHeld throws when the lock file is gone", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock();
    await rm(lockPath(1));

    await expect(lock.assertHeld()).rejects.toThrow("startup lock was lost");
  });

  test("a renewal that sees a higher generation marks the lease lost for good", async () => {
    await setupTestHome();
    const lock = await acquireDetachedRuntimeLock({ renewMs: 10 });
    await Bun.write(lockPath(2), foreignLock());
    await Bun.sleep(60);
    await rm(lockPath(2));

    await expect(lock.assertHeld()).rejects.toThrow("startup lock was lost");
    await lock.release();
  });
});
