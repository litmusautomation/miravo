import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { MiravoError } from "@miravo/shared";
import { colors } from "consola/utils";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { displayPath } from "../lib/display-path.ts";
import { SKILL_FILES } from "../lib/skill-files.ts";
import { writeOutput } from "../logger.ts";

interface SkillInstallOptions {
  readonly force?: boolean;
}

type LinkState = "missing" | "shared" | "linked" | "elsewhere" | "folder" | "file";

export function registerSkillCommand(program: MiravoCommand): void {
  const skill = program.command("skill").description("Manage the Miravo agent skill");

  skill
    .command("install")
    .description("Install or update the Miravo skill for your agents")
    .option("--force", "Replace a folder or link in the way at the Claude Code path")
    .examples([
      ["miravo skill install", "Install the skill, or update it in place"],
      ["miravo skill install --force", "Replace a folder or link in the way"],
    ])
    .action(async (options: SkillInstallOptions) => {
      try {
        await installSkill(options);
      } catch (error) {
        handleCommandError(error);
      }
    });
}

function userHome(): string {
  const fromEnv = process.platform === "win32" ? Bun.env["USERPROFILE"] : Bun.env["HOME"];
  return fromEnv || homedir();
}

async function realOrResolved(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function linkTarget(link: string): Promise<string> {
  const raw = (await readlink(link)).replace(/^\\\\\?\\/, "");
  return resolve(dirname(link), raw);
}

async function isCurrent(dir: string): Promise<boolean> {
  const info = await lstat(dir).catch(() => null);
  if (!info?.isDirectory()) return false;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => !entry.isDirectory());
  if (files.length !== SKILL_FILES.length) return false;
  const expected = new Map(SKILL_FILES.map((file) => [file.path, file.content]));
  for (const entry of files) {
    const path = join(entry.parentPath, entry.name);
    const content = expected.get(relative(dir, path).split(sep).join("/"));
    if (!entry.isFile() || content === undefined) return false;
    if ((await readFile(path, "utf8")) !== content) return false;
  }
  return true;
}

async function linkState(link: string, dir: string): Promise<LinkState> {
  const [linkParent, dirParent] = await Promise.all([
    realOrResolved(dirname(link)),
    realOrResolved(dirname(dir)),
  ]);
  if (samePath(linkParent, dirParent)) return "shared";
  const info = await lstat(link).catch(() => null);
  if (!info) return "missing";
  if (info.isSymbolicLink()) {
    const target = await linkTarget(link);
    const entry = join(await realOrResolved(dirname(target)), basename(target));
    return samePath(entry, join(dirParent, basename(dir))) ? "linked" : "elsewhere";
  }
  return info.isDirectory() ? "folder" : "file";
}

async function linkConflict(link: string, dir: string, state: LinkState): Promise<string | null> {
  switch (state) {
    case "elsewhere":
      return `${displayPath(link)} links to ${displayPath(await linkTarget(link))}, not ${displayPath(dir)}.`;
    case "folder":
      return `${displayPath(link)} is a folder, not a link to ${displayPath(dir)}.`;
    case "file":
      return `${displayPath(link)} is a file, not a link to ${displayPath(dir)}.`;
    case "missing":
    case "shared":
    case "linked":
      return null;
    default: {
      const unreachable: never = state;
      return unreachable;
    }
  }
}

async function writeSkill(dir: string): Promise<void> {
  const suffix = `${process.pid}-${Date.now()}`;
  const staged = `${dir}.new-${suffix}`;
  const old = `${dir}.old-${suffix}`;
  await rm(staged, { recursive: true, force: true });
  for (const file of SKILL_FILES) {
    const dest = join(staged, file.path);
    await mkdir(dirname(dest), { recursive: true });
    await Bun.write(dest, file.content);
  }
  const existing = await lstat(dir).catch(() => null);
  if (existing) await rename(dir, old);
  try {
    await rename(staged, dir);
  } catch (error) {
    if (existing) await rename(old, dir);
    await rm(staged, { recursive: true, force: true });
    throw error;
  }
  if (existing) await rm(old, { recursive: true, force: true });
}

async function installSkill(options: SkillInstallOptions): Promise<void> {
  const home = userHome();
  const dir = join(home, ".agents", "skills", "miravo");
  const link = join(home, ".claude", "skills", "miravo");

  const linked = await linkState(link, dir);
  const conflict = await linkConflict(link, dir, linked);

  const existed = (await lstat(dir).catch(() => null)) !== null;
  if (await isCurrent(dir)) {
    writeOutput(`  ${colors.dim("up to date")} ${displayPath(dir)}`);
  } else {
    await mkdir(dirname(dir), { recursive: true });
    await writeSkill(dir);
    writeOutput(`  ${colors.green(existed ? "updated" : "installed")} ${displayPath(dir)}`);
  }

  if (conflict && !options.force) {
    throw new MiravoError(
      conflict,
      "Back up anything you want to keep there, then run 'miravo skill install --force' to replace it with a link. A link is removed; the folder it points to is kept.",
    );
  }

  if (linked === "shared" || linked === "linked") {
    writeOutput(`  ${colors.dim("up to date")} ${displayPath(link)} -> ${displayPath(dir)}`);
    return;
  }
  if (linked === "elsewhere" || linked === "file") await unlink(link);
  else if (linked === "folder") await rm(link, { recursive: true });
  await mkdir(dirname(link), { recursive: true });
  await symlink(dir, link, "junction");
  const verb = linked === "missing" ? "linked" : "replaced";
  writeOutput(`  ${colors.green(verb)} ${displayPath(link)} -> ${displayPath(dir)}`);
}
