import { dirname, resolve, sep } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import { MIRAVO_VERSION, MiravoError } from "@miravo/shared";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { fetchLatestPublishedVersion, isNewerThanInstalled } from "../lib/update-check.ts";
import { writeOutput, writeStatus } from "../logger.ts";

const INSTALLER_URL = "https://cdn.jsdelivr.net/npm/@litmusio/miravo/install.sh";
const NPM_PACKAGE = "@litmusio/miravo";
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/;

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

function detectInstallKind(): InstallKind {
  const binDir = resolve(resolveMiravoHome(), "bin");
  const running = resolve(dirname(process.execPath));
  return running === binDir || running.startsWith(`${binDir}${sep}`) ? "standalone" : "npm";
}

function assertVersion(value: string): string {
  const version = value.trim().replace(/^v/, "");
  if (!VERSION_PATTERN.test(version)) {
    throw new MiravoError(
      `Invalid version '${value}'.`,
      `Pass a published version, for example --to ${MIRAVO_VERSION}. See https://www.npmjs.com/package/${NPM_PACKAGE}?activeTab=versions`,
    );
  }
  return version;
}

async function buildPlan(options: UpgradeOptions): Promise<UpgradePlan> {
  const installKind = detectInstallKind();
  const target = options.to ? assertVersion(options.to) : null;
  const latestVersion = target ?? (await fetchLatestPublishedVersion());

  return {
    currentVersion: MIRAVO_VERSION,
    installKind,
    latestVersion,
    upgradeAvailable: latestVersion !== null && isNewerThanInstalled(latestVersion, MIRAVO_VERSION),
  };
}

function reportPlan(plan: UpgradePlan, json: boolean): void {
  if (json) {
    writeOutput(JSON.stringify(plan, null, 2));
    return;
  }

  if (plan.latestVersion === null) {
    writeStatus(
      `Installed ${plan.currentVersion}. Could not reach the registry to find the latest version. Retry, or pin one with --version <version>.`,
    );
    return;
  }
  if (!plan.upgradeAvailable) {
    writeStatus(`Miravo ${plan.currentVersion} is up to date.`);
    return;
  }
  writeStatus(`Miravo ${plan.currentVersion} is behind ${plan.latestVersion}.`);
}

async function runInstaller(version: string): Promise<void> {
  const script = `curl -fsSL ${INSTALLER_URL} | bash -s -- --version ${version}`;
  writeStatus(`Running: ${script}`);

  const proc = Bun.spawn({
    cmd: ["bash", "-c", script],
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new MiravoError(
      `The installer exited with code ${code}.`,
      `Run it yourself to see the full output: ${script}`,
    );
  }
}

async function upgrade(options: UpgradeOptions): Promise<void> {
  const plan = await buildPlan(options);

  if (options.check) {
    reportPlan(plan, options.json === true);
    return;
  }

  if (plan.latestVersion === null) {
    throw new MiravoError(
      "Could not reach the registry to find the latest Miravo version.",
      `Check your network, or pin one with: miravo upgrade --to ${MIRAVO_VERSION}`,
    );
  }

  if (!plan.upgradeAvailable && !options.to) {
    reportPlan(plan, options.json === true);
    return;
  }

  if (plan.installKind === "npm") {
    throw new MiravoError(
      `This Miravo was installed from npm, so it upgrades through npm.`,
      `Run: npm install -g ${NPM_PACKAGE}@${plan.latestVersion}`,
    );
  }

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
