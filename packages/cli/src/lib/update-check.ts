import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import { MIRAVO_VERSION } from "@miravo/shared";
import type { Command } from "commander";
import { isJsonLogFormat, isQuiet, writeStatus } from "../logger.ts";

const UPDATE_CHECK_URL = "https://registry.npmjs.org/-/package/@litmusio%2fmiravo/dist-tags";
const UPDATE_DOCS_URL = "https://miravo.litmus.io/docs#install-miravo-yourself";
const UPDATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_TIMEOUT_MS = 1_000;
const UPDATE_CACHE_VERSION = 1;
const UPDATE_CHECK_OPT_OUT_ENV = "MIRAVO_NO_UPDATE_CHECK";
const UPDATE_CHECK_BACKGROUND_ENV = "MIRAVO_INTERNAL_UPDATE_CHECK";

interface UpdateCheckCache {
  readonly version: 1;
  readonly lastCheckedAt: string;
  readonly latestVersion?: string;
}

interface UpdateCheckDeps {
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly writeNotice?: (message: string) => void;
  readonly runBackgroundRefresh?: () => void;
  readonly currentVersion?: string;
}

interface UpdateCheckContext {
  readonly commandPath: readonly string[];
  readonly rootInvokedWithoutArgs: boolean;
  readonly commandJsonOutput: boolean;
}

interface ShouldSkipOptions extends UpdateCheckContext {
  readonly quiet: boolean;
  readonly jsonLogFormat: boolean;
}

interface VersionParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease?: string;
}

let updateCheckStarted = false;

function cacheFilePath(): string {
  return join(resolveMiravoHome(), "state", "update-check.json");
}

function parseVersion(value: string): VersionParts | null {
  const match =
    /^(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)(?:-(?<prerelease>[A-Za-z0-9.]+))?$/.exec(value);
  if (!match?.groups) return null;
  return {
    major: Number(match.groups["major"]),
    minor: Number(match.groups["minor"]),
    patch: Number(match.groups["patch"]),
    ...(match.groups["prerelease"] ? { prerelease: match.groups["prerelease"] } : {}),
  };
}

function compareVersions(left: string, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;

  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;

  if (!a.prerelease && !b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  if (a.prerelease === b.prerelease) return 0;
  return comparePrerelease(a.prerelease, b.prerelease);
}

function comparePrerelease(left: string, right: string): number {
  const leftParts = left.split(".");
  const rightParts = right.split(".");
  const maxLength = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < maxLength; index += 1) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;

    const leftIsNumeric = /^\d+$/.test(leftPart);
    const rightIsNumeric = /^\d+$/.test(rightPart);
    if (leftIsNumeric && rightIsNumeric) {
      return Number(leftPart) - Number(rightPart);
    }
    if (leftIsNumeric && !rightIsNumeric) return -1;
    if (!leftIsNumeric && rightIsNumeric) return 1;

    if (leftPart < rightPart) return -1;
    if (leftPart > rightPart) return 1;
  }

  return 0;
}

function isNewerVersion(candidate: string, current: string): boolean {
  const comparison = compareVersions(candidate, current);
  return comparison !== null && comparison > 0;
}

async function loadCache(): Promise<UpdateCheckCache | null> {
  const file = Bun.file(cacheFilePath());
  if (!(await file.exists())) return null;
  try {
    const raw: unknown = await file.json();
    if (!raw || typeof raw !== "object") return null;
    const candidate = raw as Partial<UpdateCheckCache>;
    if (candidate.version !== UPDATE_CACHE_VERSION) return null;
    if (typeof candidate.lastCheckedAt !== "string") return null;
    if (candidate.latestVersion !== undefined && typeof candidate.latestVersion !== "string") {
      return null;
    }
    return {
      version: UPDATE_CACHE_VERSION,
      lastCheckedAt: candidate.lastCheckedAt,
      ...(candidate.latestVersion ? { latestVersion: candidate.latestVersion } : {}),
    };
  } catch {
    return null;
  }
}

async function saveCache(cache: UpdateCheckCache): Promise<void> {
  const stateDir = join(resolveMiravoHome(), "state");
  await mkdir(stateDir, { recursive: true });
  await Bun.write(cacheFilePath(), `${JSON.stringify(cache, null, 2)}\n`);
}

function isFreshCache(cache: UpdateCheckCache, nowMs: number): boolean {
  const lastCheckedAt = Date.parse(cache.lastCheckedAt);
  if (!Number.isFinite(lastCheckedAt)) return false;
  return nowMs - lastCheckedAt < UPDATE_CACHE_TTL_MS;
}

function buildUpdateMessage(currentVersion: string, latestVersion: string): string {
  return `New Miravo version available: ${currentVersion} -> ${latestVersion}. Update: ${UPDATE_DOCS_URL}`;
}

function runBackgroundRefresh(): void {
  try {
    const proc = Bun.spawn({
      cmd: [process.execPath, ...process.argv.slice(1)],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      env: {
        ...process.env,
        [UPDATE_CHECK_BACKGROUND_ENV]: "1",
        [UPDATE_CHECK_OPT_OUT_ENV]: "1",
      },
    });
    proc.unref();
  } catch {}
}

async function fetchLatestVersion(fetchImpl: typeof fetch): Promise<string | null> {
  const response = await fetchImpl(UPDATE_CHECK_URL, {
    headers: {
      Accept: "application/json",
      "User-Agent": `miravo/${MIRAVO_VERSION}`,
    },
    signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
  });
  if (!response.ok) return null;

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object") return null;
  const latest = (payload as { latest?: unknown }).latest;
  if (typeof latest !== "string") return null;

  const version = latest.trim();
  return parseVersion(version) ? version : null;
}

function shouldSkipUpdateCheck(options: ShouldSkipOptions): boolean {
  // No TTY gate: the notice goes to stderr, so a piped stdout stays clean while
  // an agent still learns it is running a stale version. Machine-readable output
  // and --quiet are what suppress it.
  if (Bun.env["CI"] && Bun.env["CI"].trim().length > 0) return true;
  if (Bun.env[UPDATE_CHECK_OPT_OUT_ENV] === "1") return true;
  if (options.quiet || options.jsonLogFormat || options.commandJsonOutput) return true;
  if (options.rootInvokedWithoutArgs) return true;
  return options.commandPath[0] === "completion";
}

function collectCommandPath(command: Command): string[] {
  const names: string[] = [];
  for (let cursor: Command | null = command; cursor; cursor = cursor.parent ?? null) {
    if (cursor.parent) names.push(cursor.name());
  }
  return names.reverse();
}

function readRawArgs(program: Command): string[] {
  const candidate = program as Command & { rawArgs?: string[] };
  if (Array.isArray(candidate.rawArgs)) return candidate.rawArgs;
  return process.argv;
}

export function buildUpdateCheckContext(
  program: Command,
  actionCommand: Command,
): UpdateCheckContext {
  const rawArgs = readRawArgs(program);
  return {
    commandPath: collectCommandPath(actionCommand),
    rootInvokedWithoutArgs: actionCommand === program && rawArgs.slice(2).length === 0,
    commandJsonOutput: actionCommand.opts<{ json?: boolean }>().json === true,
  };
}

export function resetUpdateCheckForTests(): void {
  updateCheckStarted = false;
}

export async function refreshUpdateCheckCache(deps: UpdateCheckDeps = {}): Promise<void> {
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const currentVersion = deps.currentVersion ?? MIRAVO_VERSION;
  const writeNotice = deps.writeNotice ?? writeStatus;
  const nowMs = now();
  const cached = await loadCache();
  let latestVersion = cached?.latestVersion;
  try {
    const fetchedVersion = await fetchLatestVersion(fetchImpl);
    if (fetchedVersion) latestVersion = fetchedVersion;
  } catch {}

  try {
    await saveCache({
      version: UPDATE_CACHE_VERSION,
      lastCheckedAt: new Date(nowMs).toISOString(),
      ...(latestVersion ? { latestVersion } : {}),
    });
  } catch {}

  if (latestVersion && isNewerVersion(latestVersion, currentVersion)) {
    writeNotice(buildUpdateMessage(currentVersion, latestVersion));
  }
}

export async function maybeHandleBackgroundUpdateCheck(
  deps: UpdateCheckDeps = {},
): Promise<boolean> {
  if (Bun.env[UPDATE_CHECK_BACKGROUND_ENV] !== "1") return false;
  await refreshUpdateCheckCache(deps);
  return true;
}

export async function maybeNotifyAboutUpdate(
  context: UpdateCheckContext,
  deps: UpdateCheckDeps = {},
): Promise<void> {
  if (updateCheckStarted) return;
  updateCheckStarted = true;

  const now = deps.now ?? Date.now;
  if (
    shouldSkipUpdateCheck({
      ...context,
      quiet: isQuiet(),
      jsonLogFormat: isJsonLogFormat(),
    })
  ) {
    return;
  }

  const writeNotice = deps.writeNotice ?? writeStatus;
  const currentVersion = deps.currentVersion ?? MIRAVO_VERSION;
  const nowMs = now();
  const cached = await loadCache();

  if (cached?.latestVersion && isNewerVersion(cached.latestVersion, currentVersion)) {
    writeNotice(buildUpdateMessage(currentVersion, cached.latestVersion));
  }
  if (cached && isFreshCache(cached, nowMs)) {
    return;
  }

  const backgroundRefresh = deps.runBackgroundRefresh ?? runBackgroundRefresh;
  backgroundRefresh();
}

/** The latest published version, or null when the registry cannot be reached. */
export async function fetchLatestPublishedVersion(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<string | null> {
  try {
    return await fetchLatestVersion(fetchImpl);
  } catch {
    return null;
  }
}

/** True when `candidate` is a later release than `current`. */
export function isNewerThanInstalled(candidate: string, current: string): boolean {
  return isNewerVersion(candidate, current);
}
