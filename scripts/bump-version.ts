#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SEMVER_REGEX = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$/;

interface VersionSite {
  readonly path: string;
  readonly pattern: RegExp;
  readonly markers: number;
  readonly replacement: (version: string) => string;
}

const VERSION_SITES: readonly VersionSite[] = [
  {
    path: "packages/shared/src/constants.ts",
    pattern: /export const MIRAVO_VERSION = "[^"]+"/,
    markers: 1,
    replacement: (version) => `export const MIRAVO_VERSION = "${version}"`,
  },
  {
    path: "examples/miravo-litmus-edge-dfd/docker-compose.yml",
    pattern: /\$\{MIRAVO_VERSION:-[^}]+\}/g,
    markers: 2,
    replacement: (version) => `\${MIRAVO_VERSION:-${version}}`,
  },
];

function main(): void {
  const version = process.argv[2];
  if (!version || !SEMVER_REGEX.test(version)) {
    console.error("Usage: bun run scripts/bump-version.ts <version>");
    console.error("Example: bun run scripts/bump-version.ts 1.1.0");
    process.exit(1);
  }

  const repoRoot = resolve(import.meta.dir, "..");
  const updates = VERSION_SITES.map((site) => {
    const path = resolve(repoRoot, site.path);
    const original = readFileSync(path, "utf-8");
    const found = original.match(new RegExp(site.pattern.source, "g"))?.length ?? 0;
    if (found !== site.markers) {
      console.error(
        `Expected ${site.markers} version marker(s) in ${site.path}, found ${found}. Restore ${site.pattern} at each pinned version; no file was changed.`,
      );
      process.exit(1);
    }
    return { site, path, updated: original.replace(site.pattern, site.replacement(version)) };
  });
  for (const { site, path, updated } of updates) {
    writeFileSync(path, updated);
    console.log(`${site.path} → ${version}`);
  }
}

main();
