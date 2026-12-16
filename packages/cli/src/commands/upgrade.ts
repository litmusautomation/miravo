import { sep } from "node:path";
import { MIRAVO_VERSION, MiravoError } from "@miravo/shared";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { isPidAlive, readDetachedRuntimeOrNull } from "../lib/detached-runtime.ts";
import {
  fetchLatestPublishedVersion,
  isNewerVersion,
  NPM_PACKAGE,
  parseVersion,
} from "../lib/update-check.ts";
import { writeOutput, writeStatus } from "../logger.ts";

export const INSTALL_URL = "https://miravo.litmus.io/install";
export const INSTALL_PS1_URL = "https://miravo.litmus.io/install.ps1";

interface UpgradeOptions {
  readonly check?: boolean;
  readonly json?: boolean;
  readonly to?: string;
}

type InstallKind = "standalone" | "npm";

interface UpgradePlan {
  readonly currentVersion: string;
  readonly installKind: InstallKind;
  readonly latestVersion: string | null;
  readonly upgradeAvailable: boolean;
}

// A standalone install sits at a different path on each platform, so the npm
// layout is what we match on.
function detectInstallKind(): InstallKind {
  return process.execPath.includes(`${sep}node_modules${sep}`) ? "npm" : "standalone";
}

function normalizeVersion(value: string): string {
  const version = value.trim().replace(/^v/, "");
  if (parseVersion(version) === null) {
    throw new MiravoError(
      `Invalid version '${value}'.`,
      `Pass a published version, for example --to ${MIRAVO_VERSION}. See https://www.npmjs.com/package/${NPM_PACKAGE}?activeTab=versions`,
    );
  }
  return version;
}

async function buildPlan(options: UpgradeOptions): Promise<UpgradePlan> {
  const installKind = detectInstallKind();
  const target = options.to ? normalizeVersion(options.to) : null;
  const latestVersion = target ?? (await fetchLatestPublishedVersion());

  return {
    currentVersion: MIRAVO_VERSION,
    installKind,
    latestVersion,
    upgradeAvailable: latestVersion !== null && isNewerVersion(latestVersion, MIRAVO_VERSION),
  };
}

function reportPlan(plan: UpgradePlan, json: boolean): void {
  if (json) {
    writeOutput(JSON.stringify(plan, null, 2));
    return;
  }

  if (plan.latestVersion === null) {
    writeStatus(
      `Installed ${plan.currentVersion}. Could not reach the registry to find the latest version. Retry, or pin one with --to <version>.`,
    );
    return;
  }
  if (!plan.upgradeAvailable) {
    writeStatus(`Miravo ${plan.currentVersion} is up to date.`);
    return;
  }
  writeStatus(`Miravo ${plan.currentVersion} is behind ${plan.latestVersion}.`);
}

interface InstallerInvocation {
  readonly cmd: string[];
  readonly env: Record<string, string>;
}

function installerInvocation(version: string): InstallerInvocation {
  if (process.platform === "win32") {
    // install.ps1 reads the version from the environment; irm | iex takes no arguments.
    return {
      cmd: ["powershell", "-NoProfile", "-Command", `irm ${INSTALL_PS1_URL} | iex`],
      env: { MIRAVO_VERSION: version },
    };
  }
  return {
    cmd: ["bash", "-c", `curl -fsSL ${INSTALL_URL} | bash -s -- --version ${version}`],
    env: {},
  };
}

async function runInstaller(version: string): Promise<void> {
  const { cmd, env } = installerInvocation(version);
  writeStatus(`Installing Miravo ${version}.`);

  const proc = Bun.spawn({
    cmd,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    // The installer's skill prompt waits on a terminal an agent does not have.
    env: { ...process.env, ...env, MIRAVO_INSTALL_SKILL: "0" },
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new MiravoError(
      `The Miravo installer exited with code ${code}.`,
      `Run it yourself to see why: ${cmd.join(" ")}`,
    );
  }
}

/** The installer deletes console-dist, nodesets and native, which a running factory is using. */
async function assertNoRunningFactory(): Promise<void> {
  const runtime = await readDetachedRuntimeOrNull();
  if (!runtime || !isPidAlive(runtime.pid)) return;
  throw new MiravoError(
    `A Miravo factory is running as process ${runtime.pid}, and upgrading replaces the files it is serving from.`,
    "Stop it with `miravo stop`, then upgrade.",
  );
}

async function upgrade(options: UpgradeOptions): Promise<void> {
  const json = options.json === true;
  const plan = await buildPlan(options);

  if (options.check) {
    reportPlan(plan, json);
    return;
  }

  if (plan.latestVersion === null) {
    throw new MiravoError(
      "Could not reach the registry to find the latest Miravo version.",
      `Check your network, or pin one with: miravo upgrade --to ${MIRAVO_VERSION}`,
    );
  }

  if (!plan.upgradeAvailable && !options.to) {
    reportPlan(plan, json);
    return;
  }

  if (plan.installKind === "npm") {
    throw new MiravoError(
      "This Miravo was installed from npm, so it upgrades through npm.",
      `Run: npm install -g ${NPM_PACKAGE}@${plan.latestVersion}`,
    );
  }

  await assertNoRunningFactory();
  await runInstaller(plan.latestVersion);
  writeStatus(`Miravo upgraded to ${plan.latestVersion}. Start a new shell session to pick it up.`);
}

export function registerUpgradeCommand(program: MiravoCommand): void {
  program
    .command("upgrade")
    .description("Upgrade Miravo to the latest published version")
    .option("--check", "Report what an upgrade would do, and change nothing")
    .option("--json", "Machine-readable JSON output; use with --check")
    .option("--to <version>", "Install this version instead of the latest")
    .examples([
      ["miravo upgrade", "Upgrade to the latest published version"],
      ["miravo upgrade --check", "Say whether a newer version exists"],
      ["miravo upgrade --check --json", "The same, for an agent to read"],
      ["miravo upgrade --to 0.18.2", "Install one specific version"],
    ])
    .action(async (options: UpgradeOptions) => {
      try {
        await upgrade(options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
