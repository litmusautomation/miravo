import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import { captureStderr, runCliCommand, withEnvVar } from "./cli-test-setup.ts";

const SKILL_SOURCE = resolve(import.meta.dir, "..", "..", "..", "..", "skills", "miravo");

let home: string;
let dir: string;
let link: string;

beforeEach(async () => {
  process.exitCode = 0;
  home = await mkdtemp(join(tmpdir(), "miravo-skill-home-"));
  dir = join(home, ".agents", "skills", "miravo");
  link = join(home, ".claude", "skills", "miravo");
  unlockLogger();
  configureLogger({ plain: true });
  lockLogger();
});

afterEach(async () => {
  process.exitCode = 0;
  await rm(home, { recursive: true, force: true });
});

async function install(...args: string[]): Promise<string> {
  const originalWrite = process.stdout.write.bind(process.stdout);
  const chunks: string[] = [];
  process.stdout.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await withEnvVar("HOME", home, () =>
      withEnvVar("USERPROFILE", home, () => runCliCommand(["skill", "install", ...args])),
    );
  } finally {
    process.stdout.write = originalWrite;
  }
  return chunks.join("");
}

async function expectMatchesSource(root: string): Promise<void> {
  for (const rel of ["SKILL.md", "references/install.md", "agents/openai.yaml"]) {
    expect(await readFile(join(root, rel), "utf8")).toBe(
      await readFile(join(SKILL_SOURCE, rel), "utf8"),
    );
  }
}

async function expectLinkedToSkill(): Promise<void> {
  expect((await lstat(link)).isSymbolicLink()).toBe(true);
  expect(await realpath(link)).toBe(await realpath(dir));
}

describe("miravo skill install", () => {
  test("writes one copy, links Claude Code to it, and a rerun changes nothing", async () => {
    const first = await install();
    expect(process.exitCode).toBe(0);
    expect(first).toContain("installed");
    expect(first).toContain("linked");
    await expectMatchesSource(dir);
    await expectLinkedToSkill();
    await expectMatchesSource(link);

    const second = await install();
    expect(process.exitCode).toBe(0);
    expect(second.match(/up to date/g)).toHaveLength(2);
    expect(second).not.toContain("installed");
    expect((await readdir(join(home, ".agents", "skills"))).sort()).toEqual(["miravo"]);
  });

  test("updates a different copy in place and drops files the bundle no longer has", async () => {
    await install();
    await writeFile(join(dir, "SKILL.md"), "# Miravo\n\nOlder skill.");
    await writeFile(join(dir, "references", "retired.md"), "retired");

    const output = await install();
    expect(process.exitCode).toBe(0);
    expect(output).toContain("updated");
    await expectMatchesSource(dir);
    expect(await Bun.file(join(dir, "references", "retired.md")).exists()).toBe(false);
    await expectLinkedToSkill();
  });

  test("writes the shared copy but leaves a real folder at the Claude Code path alone until --force", async () => {
    await mkdir(link, { recursive: true });
    await writeFile(join(link, "SKILL.md"), "my copy");

    const stderr = await captureStderr(async () => {
      await install();
    });
    expect(process.exitCode).not.toBe(0);
    expect(stderr).toContain("miravo skill install --force");
    expect(await readFile(join(link, "SKILL.md"), "utf8")).toBe("my copy");
    await expectMatchesSource(dir);

    process.exitCode = 0;
    expect(await install("--force")).toContain("replaced");
    expect(process.exitCode).toBe(0);
    await expectLinkedToSkill();
  });

  test("repoints a link to another folder only with --force and keeps that folder's files", async () => {
    const checkout = join(home, "checkout", "skills", "miravo");
    await mkdir(checkout, { recursive: true });
    await writeFile(join(checkout, "SKILL.md"), "checkout copy");
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await symlink(checkout, link, "junction");

    await install();
    expect(process.exitCode).not.toBe(0);

    process.exitCode = 0;
    await install("--force");
    expect(process.exitCode).toBe(0);
    await expectLinkedToSkill();
    expect(await readFile(join(checkout, "SKILL.md"), "utf8")).toBe("checkout copy");
  });

  test("treats a Claude skills folder that already points at the shared folder as shared", async () => {
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await mkdir(join(home, ".claude"), { recursive: true });
    await symlink(join(home, ".agents", "skills"), join(home, ".claude", "skills"), "junction");

    await install();
    expect(process.exitCode).toBe(0);
    await install("--force");
    expect(process.exitCode).toBe(0);
    expect((await lstat(dir)).isDirectory()).toBe(true);
    await expectMatchesSource(link);
  });

  test("replaces a shared-path link with a real folder without touching its target", async () => {
    const checkout = join(home, "checkout", "skills", "miravo");
    await mkdir(checkout, { recursive: true });
    await writeFile(join(checkout, "SKILL.md"), "checkout copy");
    await mkdir(join(home, ".agents", "skills"), { recursive: true });
    await symlink(checkout, dir, "junction");

    await install();
    expect(process.exitCode).toBe(0);
    expect((await lstat(dir)).isDirectory()).toBe(true);
    await expectMatchesSource(dir);
    await expectLinkedToSkill();
    expect(await readFile(join(checkout, "SKILL.md"), "utf8")).toBe("checkout copy");
  });
});
