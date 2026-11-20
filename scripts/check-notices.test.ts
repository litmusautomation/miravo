import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { isAllowed } from "./check-notices.ts";

const checkScript = resolve(import.meta.dir, "check-notices.ts");
const buildScript = resolve(import.meta.dir, "build-notices.ts");
const roots: string[] = [];

interface FixturePackage {
  name: string;
  license: string;
  licenseText?: string;
  override?: string;
  optionalDependencies?: Record<string, string>;
  os?: string;
  installedVersion?: string;
}

const MIT_TEXT = "MIT License\n\nCopyright (c) 2020 Someone\n\nPermission is hereby granted.";

function makeFixture(packages: FixturePackage[]) {
  const root = mkdtempSync(resolve(tmpdir(), "notices-"));
  roots.push(root);
  const write = (path: string, content: string) => {
    mkdirSync(dirname(resolve(root, path)), { recursive: true });
    writeFileSync(resolve(root, path), content);
  };
  const [first, ...rest] = packages;
  const entries = packages.map((p) => {
    const meta = { optionalDependencies: p.optionalDependencies, os: p.os };
    return `    "${p.name}": ["${p.name}@1.0.0", "", ${JSON.stringify(meta)}, "sha512-x"],`;
  });
  write(
    "bun.lock",
    `{
  "lockfileVersion": 1,
  "workspaces": { "packages/app": { "name": "app", "dependencies": { "${first?.name}": "^1.0.0" } } },
  "packages": {
    "app": ["app@workspace:packages/app"],
${entries.join("\n")}
  },
}
`,
  );
  for (const p of [first, ...rest]) {
    if (!p) continue;
    write(
      `node_modules/${p.name}/package.json`,
      JSON.stringify({
        name: p.name,
        version: p.installedVersion ?? "1.0.0",
        license: p.license,
        os: p.os ? [p.os] : undefined,
      }),
    );
    if (p.licenseText) write(`node_modules/${p.name}/LICENSE`, p.licenseText);
    if (p.override) write(`licenses/overrides/${p.name}@1.0.0.txt`, p.override);
  }
  write(
    "THIRD_PARTY_NOTICES.md",
    "# Notices\n\n## Hand-written section\n\n<!-- BEGIN DEPENDENCIES -->\n\nGenerated at build time.\n\n<!-- END DEPENDENCIES -->\n",
  );
  return root;
}

function run(root: string): { code: number; stderr: string } {
  const result = Bun.spawnSync(["bun", "run", checkScript, "--fixture", root], { stderr: "pipe" });
  return { code: result.exitCode, stderr: result.stderr.toString() };
}

function build(root: string, out: string): { code: number; stderr: string } {
  const result = Bun.spawnSync(["bun", "run", buildScript, "--fixture", root, "--out", out], {
    stderr: "pipe",
  });
  return { code: result.exitCode, stderr: result.stderr.toString() };
}

function outDir(): string {
  const dir = mkdtempSync(resolve(tmpdir(), "notices-out-"));
  roots.push(dir);
  return dir;
}

const dep = (over: Partial<FixturePackage> = {}): FixturePackage => ({
  name: "dep-a",
  license: "MIT",
  licenseText: MIT_TEXT,
  ...over,
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("notices:build", () => {
  test("writes the hand-written notices with the dependency table and the licence texts", () => {
    const root = makeFixture([dep()]);
    const out = outDir();
    expect(build(root, out).code).toBe(0);
    const notices = readFileSync(resolve(out, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(notices).toContain("# Notices\n\n## Hand-written section");
    expect(notices).toContain("| dep-a | 1.0.0 | MIT | Copyright (c) 2020 Someone |");
    expect(notices).not.toContain("Generated at build time.");
    const licenses = readFileSync(resolve(out, "THIRD_PARTY_LICENSES.txt"), "utf8");
    expect(licenses).toContain("dep-a@1.0.0 (LICENSE)");
    expect(licenses).toContain("Permission is hereby granted.");
    expect(readFileSync(resolve(root, "THIRD_PARTY_NOTICES.md"), "utf8")).toContain(
      "Generated at build time.",
    );
  });

  test("lists an optional-only package that ships, not an os-restricted binary", () => {
    const root = makeFixture([
      dep({ optionalDependencies: { "dep-opt": "^1.0.0", "dep-bin": "^1.0.0" } }),
      dep({ name: "dep-opt" }),
      dep({ name: "dep-bin", os: "darwin" }),
    ]);
    const out = outDir();
    expect(build(root, out).code).toBe(0);
    const notices = readFileSync(resolve(out, "THIRD_PARTY_NOTICES.md"), "utf8");
    expect(notices).toContain("| dep-opt | 1.0.0 | MIT |");
    expect(notices).not.toContain("dep-bin");
  });

  test("refuses to write into the repository root", () => {
    const root = makeFixture([dep()]);
    const result = build(root, root);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not the repository root");
    expect(existsSync(resolve(root, "THIRD_PARTY_LICENSES.txt"))).toBe(false);
  });

  test("writes nothing when a shipped licence is not allowed", () => {
    const root = makeFixture([dep({ license: "GPL-3.0-only" })]);
    const out = outDir();
    const result = build(root, out);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('dep-a@1.0.0 has licence "GPL-3.0-only"');
    expect(existsSync(resolve(out, "THIRD_PARTY_LICENSES.txt"))).toBe(false);
  });

  test("rejects a hoisted manifest whose version differs from bun.lock", () => {
    const root = makeFixture([dep({ installedVersion: "2.0.0" })]);
    const result = build(root, outDir());
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("node_modules/dep-a is 2.0.0 but bun.lock wants 1.0.0");
  });
});

describe("check:notices", () => {
  test("passes on a fresh tree with nothing generated", () => {
    const root = makeFixture([dep()]);
    expect(run(root).code).toBe(0);
    expect(existsSync(resolve(root, "THIRD_PARTY_LICENSES.txt"))).toBe(false);
  });

  test("fails on a disallowed licence", () => {
    const result = run(makeFixture([dep({ license: "GPL-3.0-only" })]));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('dep-a@1.0.0 has licence "GPL-3.0-only"');
  });

  test("fails without its own licence file or an override, passes with an override", () => {
    const missing = run(makeFixture([dep({ licenseText: undefined })]));
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("licenses/overrides/dep-a@1.0.0.txt");
    expect(run(makeFixture([dep({ licenseText: undefined, override: MIT_TEXT })])).code).toBe(0);
    const blank = run(makeFixture([dep({ licenseText: undefined, override: " \n\t\n" })]));
    expect(blank.code).toBe(1);
    expect(blank.stderr).toContain("the override is empty");
  });
});

describe("isAllowed", () => {
  test("evaluates SPDX expressions", () => {
    expect(isAllowed("(MPL-2.0 OR Apache-2.0)")).toBe(true);
    expect(isAllowed("MIT AND ISC")).toBe(true);
    expect(isAllowed("MIT AND GPL-3.0-only")).toBe(false);
    expect(isAllowed("LGPL-3.0-or-later")).toBe(false);
    expect(isAllowed("Apache-2.0 WITH LLVM-exception")).toBe(true);
    expect(isAllowed("MIT WITH LLVM-exception")).toBe(false);
  });

  test("rejects invalid expressions", () => {
    for (const bad of [
      "MIT OR",
      "AND MIT",
      "MIT WITH",
      "MIT OR ???",
      "MIT OR Apache-2.0 WITH AND",
      "MIT WITH OR",
      "MIT OR Apache-2.0 WITH LLVM-exception+",
      "MIT OR Apache 2.0",
      "(MIT",
      "MIT)",
      "MIT ISC",
      "()",
      "",
    ]) {
      expect(isAllowed(bad)).toBe(false);
    }
  });
});
