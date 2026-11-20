import { link, mkdir, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { resolveMiravoHome } from "@miravo/core";
import { MiravoError } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { z } from "zod";
import { resolveConfiguredAdminUrl } from "./admin-client.ts";
import { acquireDetachedRuntimeLock, type StartupLock } from "./startup-lock.ts";

const DetachedRuntimeRecordSchema = z.object({
  pid: z.number().int().positive(),
  adminPort: z.number().int().positive(),
  adminHost: z.string().min(1),
  processId: z.string().min(1),
  hostname: z.string().min(1).optional(),
  startedAt: z.string().min(1),
  name: z.string().min(1).optional(),
  templatePath: z.string().min(1).optional(),
});

type DetachedRuntimeRecord = z.infer<typeof DetachedRuntimeRecordSchema>;

/** MIRAVO_HOME is single-host: a pointer written by another host is only ever released by its owner. */
export function isForeignRuntime(runtime: Pick<DetachedRuntimeRecord, "hostname">): boolean {
  return runtime.hostname !== hostname();
}

interface DetachedRuntimeIdentityResult {
  readonly status: "dead" | "verified" | "mismatch" | "unreachable";
  readonly ready: boolean;
}

type DetachedRuntimeInspection =
  | {
      readonly status: "missing";
    }
  | {
      readonly status: "verified";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
      readonly ready: boolean;
    }
  | {
      readonly status: "stale";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
      readonly previousStatus: "dead" | "mismatch";
    }
  | {
      readonly status: "unreachable";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
    };

type DetachedCommandTarget =
  | {
      readonly kind: "configured";
      readonly adminUrl: string;
      readonly source: "explicit" | "env";
    }
  | {
      readonly kind: "pointer";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
      readonly ready: boolean;
    }
  | {
      readonly kind: "missing_pointer";
    }
  | {
      readonly kind: "stale_pointer";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
      readonly previousStatus: "dead" | "mismatch";
    }
  | {
      readonly kind: "unreachable_pointer";
      readonly runtime: DetachedRuntimeRecord;
      readonly adminUrl: string;
    };

function detachedRuntimePath(): string {
  return `${resolveMiravoHome()}/detached.json`;
}

export function detachedLogPath(): string {
  return `${resolveMiravoHome()}/detached.log`;
}

async function removeFileIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

export function displayHost(host: string): string {
  if (host === "0.0.0.0" || host === "::") return "127.0.0.1";
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export function detachedRuntimeAdminUrl(
  runtime: Pick<DetachedRuntimeRecord, "adminHost" | "adminPort">,
): string {
  return `http://${displayHost(runtime.adminHost)}:${runtime.adminPort}`;
}

/**
 * Commits the pointer exclusively: `link()` fails with EEXIST when another factory committed
 * first, so two starters can never both own `detached.json`.
 */
export async function writeDetachedRuntime(runtime: DetachedRuntimeRecord): Promise<void> {
  const filePath = detachedRuntimePath();
  await mkdir(resolveMiravoHome(), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await Bun.write(tmpPath, JSON.stringify({ hostname: hostname(), ...runtime }, null, 2));
  try {
    await link(tmpPath, filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new MiravoError(
        `Another factory committed its runtime pointer first for MIRAVO_HOME=${resolveMiravoHome()}.`,
        "Stop it with 'miravo stop', or set a different MIRAVO_HOME to run a second factory.",
      );
    }
    throw error;
  } finally {
    await removeFileIfExists(tmpPath);
  }
}

/**
 * `null` only when no pointer file exists. A file that exists but cannot be read or validated is
 * some factory's pointer in a shape this CLI does not know, so it throws instead of reading as
 * "no factory" (a start on other ports would share the persistence with it).
 */
export async function readDetachedRuntime(): Promise<DetachedRuntimeRecord | null> {
  const path = detachedRuntimePath();
  const file = Bun.file(path);
  if (!(await file.exists())) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw describeDetachedPointerUnreadable(path);
  }
  const result = DetachedRuntimeRecordSchema.safeParse(parsed);
  if (!result.success) throw describeDetachedPointerUnreadable(path);
  return result.data;
}

/** Like `readDetachedRuntime`, but an unreadable pointer counts as not matching (cleanup, polling). */
export async function readDetachedRuntimeOrNull(): Promise<DetachedRuntimeRecord | null> {
  try {
    return await readDetachedRuntime();
  } catch (error) {
    if (error instanceof MiravoError) return null;
    throw error;
  }
}

export async function removeDetachedRuntime(): Promise<void> {
  await removeFileIfExists(detachedRuntimePath());
}

const POINTER_LOCK_WAIT_MS = 3_000;

async function acquireLockWithin(ms: number, signal?: AbortSignal): Promise<StartupLock | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await acquireDetachedRuntimeLock();
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof MiravoError) || Date.now() >= deadline) return null;
      await sleep(25, undefined, { signal });
    }
  }
}

export async function removeDetachedRuntimeIfMatches(
  identity: {
    readonly pid: number;
    readonly processId: string;
  },
  heldLock?: StartupLock,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const isOurs = async (): Promise<boolean> => {
    const runtime = await readDetachedRuntimeOrNull();
    return runtime?.pid === identity.pid && runtime.processId === identity.processId;
  };
  if (!(await isOurs())) return false;

  const lock = heldLock ?? (await acquireLockWithin(POINTER_LOCK_WAIT_MS, signal));
  if (!lock) return false;
  try {
    signal?.throwIfAborted();
    await lock.assertHeld();
    if (!(await isOurs())) return false;
    signal?.throwIfAborted();
    await removeDetachedRuntime();
    return true;
  } finally {
    if (!heldLock) await lock.release();
  }
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error.code === "EPERM" || error.code === "EACCES")
    ) {
      return true;
    }
    return false;
  }
}

export async function probeDetachedRuntimeIdentity(
  runtime: DetachedRuntimeRecord,
  signal?: AbortSignal,
): Promise<DetachedRuntimeIdentityResult> {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(2_000);
  try {
    const response = await fetch(`${detachedRuntimeAdminUrl(runtime)}${ADMIN_API_PREFIX}/readyz`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const bodyText = await response.text();
    signal?.throwIfAborted();
    let body: unknown;
    try {
      body = JSON.parse(bodyText) as unknown;
    } catch {
      return isForeignRuntime(runtime)
        ? { status: "unreachable", ready: false }
        : { status: "mismatch", ready: false };
    }

    if (
      typeof body !== "object" ||
      body === null ||
      !("processId" in body) ||
      typeof body["processId"] !== "string"
    ) {
      return isForeignRuntime(runtime)
        ? { status: "unreachable", ready: false }
        : { status: "mismatch", ready: false };
    }

    if (body["processId"] !== runtime.processId) {
      return isForeignRuntime(runtime)
        ? { status: "unreachable", ready: false }
        : { status: "mismatch", ready: false };
    }

    return { status: "verified", ready: response.ok };
  } catch {
    signal?.throwIfAborted();
    if (isForeignRuntime(runtime)) return { status: "unreachable", ready: false };
    return isPidAlive(runtime.pid)
      ? { status: "unreachable", ready: false }
      : { status: "dead", ready: false };
  }
}

async function inspectDetachedRuntime(
  lockHeld = false,
  signal?: AbortSignal,
): Promise<DetachedRuntimeInspection> {
  const runtime = await readDetachedRuntime();
  signal?.throwIfAborted();
  if (!runtime) {
    return { status: "missing" };
  }

  const adminUrl = detachedRuntimeAdminUrl(runtime);
  const identity = await probeDetachedRuntimeIdentity(runtime, signal);
  signal?.throwIfAborted();

  if (identity.status === "verified") {
    return {
      status: "verified",
      runtime,
      adminUrl,
      ready: identity.ready,
    };
  }

  if (identity.status === "unreachable") {
    return {
      status: "unreachable",
      runtime,
      adminUrl,
    };
  }

  const stale = { pid: runtime.pid, processId: runtime.processId };
  if (lockHeld) {
    const current = await readDetachedRuntime();
    if (current?.pid === stale.pid && current.processId === stale.processId) {
      signal?.throwIfAborted();
      await removeDetachedRuntime();
    }
  } else {
    await removeDetachedRuntimeIfMatches(stale, undefined, signal);
  }
  return {
    status: "stale",
    runtime,
    adminUrl,
    previousStatus: identity.status,
  };
}

export async function resolveDetachedCommandTarget(options: {
  readonly adminUrl?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<DetachedCommandTarget> {
  options.signal?.throwIfAborted();
  const configured = resolveConfiguredAdminUrl(options.adminUrl);
  if (configured) {
    return {
      kind: "configured",
      adminUrl: configured.adminUrl,
      source: configured.source,
    };
  }

  const runtime = await inspectDetachedRuntime(false, options.signal);
  switch (runtime.status) {
    case "verified":
      return {
        kind: "pointer",
        runtime: runtime.runtime,
        adminUrl: runtime.adminUrl,
        ready: runtime.ready,
      };
    case "stale":
      return {
        kind: "stale_pointer",
        runtime: runtime.runtime,
        adminUrl: runtime.adminUrl,
        previousStatus: runtime.previousStatus,
      };
    case "unreachable":
      return {
        kind: "unreachable_pointer",
        runtime: runtime.runtime,
        adminUrl: runtime.adminUrl,
      };
    case "missing":
      return { kind: "missing_pointer" };
  }
}

interface FactoryTarget {
  readonly adminUrl: string;
  readonly source: "explicit" | "env" | "pointer";
  readonly runtime?: DetachedRuntimeRecord;
}

/** Nothing selected a factory: no flag, no env, no pointer in MIRAVO_HOME. */
export class FactoryNotFoundError extends MiravoError {}

/**
 * The one targeting rule for every runtime verb: `--admin-url`, then MIRAVO_ADMIN_URL, then the
 * MIRAVO_HOME pointer (`detached.json`, written by both `start` and `start -d`). Nothing else is
 * probed. A missing, stale (removed) or unreachable pointer throws with a fix hint.
 * MIRAVO_ADMIN_HOST/PORT only choose where `start` binds; clients ignore them.
 */
export async function resolveFactoryTarget(
  adminUrl?: string,
  signal?: AbortSignal,
): Promise<FactoryTarget> {
  const target = await resolveDetachedCommandTarget({ adminUrl, signal });
  switch (target.kind) {
    case "configured":
      return { adminUrl: target.adminUrl, source: target.source };
    case "pointer":
      return { adminUrl: target.adminUrl, source: "pointer", runtime: target.runtime };
    case "missing_pointer":
      throw describeDetachedPointerMissing();
    case "stale_pointer":
      throw describeDetachedPointerStale({
        adminUrl: target.adminUrl,
        previousStatus: target.previousStatus,
      });
    case "unreachable_pointer":
      throw describeDetachedPointerUnreachable({
        adminUrl: target.adminUrl,
        pid: target.runtime.pid,
        hostname: target.runtime.hostname,
      });
  }
}

export async function resolveRuntimeAdminUrl(
  adminUrl?: string,
  signal?: AbortSignal,
): Promise<string> {
  return (await resolveFactoryTarget(adminUrl, signal)).adminUrl;
}

/**
 * One factory per MIRAVO_HOME; unverifiable pointers fail closed. Remove only a same-host
 * mismatched identity, or unreachable HTTP with a dead PID. Foreign pointers and unreachable
 * live PIDs stay occupied; matching this process's PID proves nothing (e.g. shared container PID 1).
 */
export async function assertNoLiveFactory(): Promise<void> {
  const current = await inspectDetachedRuntime(true);
  if (current.status === "verified") {
    throw new MiravoError(
      `A Miravo factory is already running for MIRAVO_HOME=${resolveMiravoHome()} (PID ${current.runtime.pid} at ${current.adminUrl}).`,
      "Stop it with 'miravo stop', or set a different MIRAVO_HOME to run a second factory.",
    );
  }
  if (current.status === "unreachable") {
    throw describeDetachedPointerUnreachable({
      adminUrl: current.adminUrl,
      pid: current.runtime.pid,
      hostname: current.runtime.hostname,
    });
  }
}

export function describeDetachedPointerMissing(): MiravoError {
  return new FactoryNotFoundError(
    `No Miravo factory found for MIRAVO_HOME=${resolveMiravoHome()}.`,
    "Start one with `miravo start`, or pass --admin-url / set MIRAVO_ADMIN_URL.",
  );
}

export function describeDetachedPointerStale(options: {
  readonly adminUrl: string;
  readonly previousStatus: "dead" | "mismatch";
}): MiravoError {
  const reason =
    options.previousStatus === "dead"
      ? "nothing answers there and its process is gone"
      : `its process ID no longer matches ${ADMIN_API_PREFIX}/readyz`;
  return new MiravoError(
    "The saved factory is gone and its pointer was removed.",
    `It pointed at ${options.adminUrl}, but ${reason}. Start a new one with 'miravo start', or pass --admin-url.`,
  );
}

export function describeDetachedPointerUnreachable(options: {
  readonly adminUrl: string;
  readonly pid: number;
  readonly hostname: string | undefined;
}): MiravoError {
  if (options.hostname === undefined) {
    return new MiravoError(
      `Factory pointer ${detachedRuntimePath()} records no host (PID ${options.pid}), so it cannot be verified.`,
      `Stop that factory ('miravo stop --admin-url ${options.adminUrl}' from a host that can reach it), or delete '${detachedRuntimePath()}' if no factory is running.`,
    );
  }
  if (options.hostname !== hostname()) {
    return new MiravoError(
      `Factory pointer ${detachedRuntimePath()} was written by host '${options.hostname}' (PID ${options.pid}).`,
      `MIRAVO_HOME must not be shared across hosts or containers. Stop that factory there ('miravo stop --admin-url ${options.adminUrl}' from a host that can reach it), or delete '${detachedRuntimePath()}' if it is gone.`,
    );
  }
  return new MiravoError(
    `The factory (PID ${options.pid}) is unreachable at ${options.adminUrl}.`,
    `Retry later, or run 'miravo stop --admin-url ${options.adminUrl}' (it may be suspended or stalled). If PID ${options.pid} is not a Miravo factory, delete '${detachedRuntimePath()}'.`,
  );
}

function describeDetachedPointerUnreadable(path: string): MiravoError {
  return new MiravoError(
    `Factory pointer ${path} exists but cannot be read, so a running factory may own this MIRAVO_HOME.`,
    `Stop that factory (pass --admin-url to 'miravo stop' if you know its address), or delete '${path}' if no factory is running.`,
  );
}

export type { DetachedRuntimeRecord };
