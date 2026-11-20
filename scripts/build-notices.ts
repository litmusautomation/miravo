#!/usr/bin/env bun
/**
 * Generates the complete third-party notices of a release artifact.
 *
 * Writes THIRD_PARTY_NOTICES.md (the committed hand-written sections with the
 * dependency table filled in between the markers) and THIRD_PARTY_LICENSES.txt
 * (the full licence texts) into a build output directory. Refuses to write
 * when a shipped package breaks the licence rules of scripts/check-notices.ts,
 * and never writes into the repository root.
 *
 * Usage:
 *   bun run notices:build --out <dir> [--fixture <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  collectShippedPackages,
  licenseProblems,
  renderLicenses,
  renderTable,
} from "./check-notices.ts";

const BEGIN_MARKER = "<!-- BEGIN DEPENDENCIES -->";
const END_MARKER = "<!-- END DEPENDENCIES -->";
const NOTICES_FILE = "THIRD_PARTY_NOTICES.md";
const LICENSES_FILE = "THIRD_PARTY_LICENSES.txt";

const repoRoot = resolve(import.meta.dir, "..");

export function buildNotices(outDir: string, root: string = repoRoot): void {
  const out = resolve(outDir);
  if (out === resolve(root)) {
    throw new Error(`--out must be a build directory, not the repository root (${out}).`);
  }
  const packages = collectShippedPackages(root);
  const problems = licenseProblems(packages);
  if (problems.length > 0) throw new Error(problems.join("\n"));

  const text = readFileSync(resolve(root, NOTICES_FILE), "utf8");
  const start = text.indexOf(BEGIN_MARKER);
  const end = text.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(
      `${NOTICES_FILE} must contain ${BEGIN_MARKER} and ${END_MARKER} around the dependency section.`,
    );
  }
  const head = text.slice(0, start + BEGIN_MARKER.length);
  mkdirSync(out, { recursive: true });
  writeFileSync(
    resolve(out, NOTICES_FILE),
    `${head}\n\n${renderTable(packages)}\n\n${text.slice(end)}`,
  );
  writeFileSync(resolve(out, LICENSES_FILE), renderLicenses(packages));
}

if (import.meta.path === Bun.main) {
  const flag = (name: string) => {
    const index = process.argv.indexOf(name);
    return index === -1 ? undefined : process.argv[index + 1];
  };
  const out = flag("--out");
  if (!out) {
    console.error("Usage: bun run notices:build --out <dir>");
    process.exit(1);
  }
  const fixture = flag("--fixture");
  try {
    buildNotices(out, fixture ? resolve(fixture) : repoRoot);
    console.log(`notices:build: wrote ${NOTICES_FILE} and ${LICENSES_FILE} to ${resolve(out)}`);
  } catch (error) {
    console.error(`notices:build: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
