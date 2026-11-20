import { link, mkdir, readdir, readFile, stat, unlink, utimes } from "node:fs/promises";
import { hostname } from "node:os";
import { resolveMiravoHome } from "@miravo/core";
import { MiravoError } from "@miravo/shared";
import { z } from "zod";

const STARTUP_LOCK_RENEW_MS = 5_000;
const STARTUP_LOCK_STALE_MS = 30_000;

const LockContentSchema = z.object({
  token: z.string().min(1),
  pid: z.number().int().positive(),
  hostname: z.string(),
  createdAt: z.string(),
});

interface StartupLockOptions {
  readonly renewMs?: number;
  readonly staleMs?: number;
}

export interface StartupLock {
  assertHeld(): Promise<void>;
  release(): Promise<void>;
}

const LOCK_PREFIX = "detached.lock.";
const GEN_FILE = /^detached\.lock\.(\d+)$/;
const TMP_FILE = /^detached\.lock\.\d+\..+\.tmp$/;
const MAX_ACQUIRE_ATTEMPTS = 20;

function lockPathFor(gen: number): string {
  return `${resolveMiravoHome()}/${LOCK_PREFIX}${gen}`;
}

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function readRaw(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function listGens(): Promise<number[]> {
  const gens: number[] = [];
  for (const name of await readdir(resolveMiravoHome())) {
    const match = GEN_FILE.exec(name);
    if (match?.[1] !== undefined) gens.push(Number(match[1]));
  }
  return gens.sort((a, b) => a - b);
}

function parseHolder(raw: string): z.infer<typeof LockContentSchema> | null {
  try {
    const parsed = LockContentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function sweepOrphanedTempFiles(staleMs: number): Promise<void> {
  for (const name of await readdir(resolveMiravoHome())) {
    if (!TMP_FILE.test(name)) continue;
    const path = `${resolveMiravoHome()}/${name}`;
    const info = await stat(path).catch(() => null);
    if (info !== null && Date.now() - info.mtimeMs > staleMs) {
      await unlinkIfExists(path).catch(() => {});
    }
  }
}

async function tryCreate(lockPath: string, content: string, token: string): Promise<boolean> {
  const tmpPath = `${lockPath}.${token}.tmp`;
  await Bun.write(tmpPath, content);
  try {
    await link(tmpPath, lockPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await unlinkIfExists(tmpPath);
  }
}

/**
 * One startup at a time per MIRAVO_HOME. The lock is a lease on generation files
 * `detached.lock.<gen>`: the highest generation is the lock, and its owner renews its mtime. A top
 * generation not renewed within `staleMs` is stale when its holder is this host (no PID check) and
 * is replaced by creating `top + 1` exclusively. A stale lock written by another host is never
 * replaced: MIRAVO_HOME is single-host, so that is a misconfiguration and fails closed. Nobody
 * renames or removes another starter's live file: a superseded owner (stalled event loop, clock
 * skew) finds a higher generation or an expired lease in `assertHeld()` before it commits
 * anything, and `release()` only expires the owner's own file (the next starter replaces it with
 * `top + 1`).
 */
export async function acquireDetachedRuntimeLock(
  options: StartupLockOptions = {},
): Promise<StartupLock> {
  const renewMs = options.renewMs ?? STARTUP_LOCK_RENEW_MS;
  const staleMs = options.staleMs ?? STARTUP_LOCK_STALE_MS;
  await mkdir(resolveMiravoHome(), { recursive: true });

  const token = crypto.randomUUID();
  const content = JSON.stringify({
    token,
    pid: process.pid,
    hostname: hostname(),
    createdAt: new Date().toISOString(),
  });

  await sweepOrphanedTempFiles(staleMs);

  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const gens = await listGens();
    const top = gens.at(-1) ?? 0;
    if (top > 0) {
      const topPath = lockPathFor(top);
      const info = await stat(topPath).catch(() => null);
      if (info === null) continue;
      const age = Date.now() - info.mtimeMs;
      const holder = parseHolder((await readRaw(topPath)) ?? "");
      if (holder && holder.hostname !== hostname() && age > staleMs && info.mtimeMs > 0) {
        throw new MiravoError(
          `Startup lock ${topPath} was written by host '${holder.hostname}' (PID ${holder.pid}).`,
          `MIRAVO_HOME must not be shared across hosts or containers. Finish or stop that start on that host, or delete '${topPath}' if it is gone.`,
        );
      }
      if (age <= staleMs) {
        const staleInS = Math.max(1, Math.ceil((staleMs - age) / 1000));
        throw new MiravoError(
          holder
            ? `Miravo startup already in progress on host '${holder.hostname}' (PID ${holder.pid}).`
            : "Miravo startup already in progress.",
          `Wait for that 'miravo start' to finish. If it died, the lock becomes stale in ~${staleInS}s, or remove '${resolveMiravoHome()}/${LOCK_PREFIX}*' once no start is running.`,
        );
      }
    }
    const gen = top + 1;
    if (!(await tryCreate(lockPathFor(gen), content, token))) continue;
    for (const lower of gens) await unlinkIfExists(lockPathFor(lower)).catch(() => {});
    return startLease(gen, content, renewMs, staleMs);
  }

  throw new MiravoError(
    "Miravo startup lock could not be acquired.",
    `Retry the command. If the problem persists, remove '${resolveMiravoHome()}/${LOCK_PREFIX}*' after confirming no 'miravo start' is starting up.`,
  );
}

function startLease(gen: number, content: string, renewMs: number, staleMs: number): StartupLock {
  const lockPath = lockPathFor(gen);
  const isSuperseded = async (): Promise<boolean> => (await listGens()).some((g) => g > gen);
  const touch = async (): Promise<void> => {
    const now = new Date();
    await utimes(lockPath, now, now);
  };

  let lost = false;
  const timer = setInterval(async () => {
    try {
      if ((await readRaw(lockPath)) === null || (await isSuperseded())) {
        lost = true;
        clearInterval(timer);
        return;
      }
      await touch();
    } catch {}
  }, renewMs);
  timer.unref();

  let released = false;
  return {
    async assertHeld() {
      if (!lost) {
        const info = await stat(lockPath).catch(() => null);
        if (
          info !== null &&
          Date.now() - info.mtimeMs < staleMs &&
          (await readRaw(lockPath)) === content &&
          !(await isSuperseded())
        ) {
          await touch();
          return;
        }
      }
      lost = true;
      throw new MiravoError(
        "Miravo startup lock was lost: another 'miravo start' reclaimed it while this one was stalled.",
        `Re-run 'miravo start'. If no other start is running, remove '${resolveMiravoHome()}/${LOCK_PREFIX}*' first.`,
      );
    },
    async release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      await utimes(lockPath, 0, 0).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    },
  };
}
