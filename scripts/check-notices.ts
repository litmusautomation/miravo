#!/usr/bin/env bun
/**
 * Third-party licence check.
 *
 * Shipped third-party packages = the production closure (dependencies,
 * optionalDependencies, never devDependencies or os/cpu
 * restricted platform binaries) of every workspace package in bun.lock. That
 * covers the standalone binary, the console dist and the site build.
 *
 * Fails when a shipped package has a licence outside the allowlist (and no
 * LICENSE_EXCEPTIONS entry), or ships no licence file and has no reviewed,
 * version-specific upstream notice in licenses/overrides/<name>@<version>.txt
 * (a "/" in the name becomes "+"). Placeholders and manifest data are never
 * substituted. Peer dependencies are not followed: a peer that ships is reached
 * through a real dependency edge.
 *
 * The notice files themselves are generated into release artifacts by
 * scripts/build-notices.ts and are never committed.
 *
 * Usage:
 *   bun run scripts/check-notices.ts                  check the repo
 *   bun run scripts/check-notices.ts --fixture <dir>  check <dir> instead of the repo
 *
 * Exit 0 when every shipped package has an allowed licence and a licence text, 1 otherwise.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Python-2.0",
  "CC-BY-4.0",
  "OFL-1.1",
]);

const ALLOWED_WITH: ReadonlySet<string> = new Set(["Apache-2.0 WITH LLVM-exception"]);

const LICENSE_EXCEPTIONS: Readonly<
  Record<string, { license: string; reason: string; copyright?: string; allowed?: boolean }>
> = {
  "dequeue@1.0.5": {
    license: "BSD-2-Clause",
    reason: "package.json has no license field; the shipped LICENSE file is the 2-clause BSD text.",
  },
  "khroma@2.1.0": {
    license: "MIT",
    reason: "package.json has no license field; the shipped license file is the MIT text.",
  },
  "precond@0.2.3": {
    license: "MIT",
    copyright: "Mathieu Turcotte",
    reason: "No license field or file; the README states MIT and names the author.",
  },
  "lightningcss@1.32.0": {
    license: "MPL-2.0",
    allowed: true,
    reason:
      "Build-time CSS tool pulled in by the Tailwind and Vite plugins. Unmodified and not part of any shipped artifact; MPL-2.0 is file-level copyleft.",
  },
};

interface LicenseText {
  file: string;
  kind: "licence" | "notice";
  text: string;
  /** The package's own root file or its reviewed override, not a vendored copy. */
  root: boolean;
}

export interface ShippedPackage {
  name: string;
  version: string;
  license: string;
  copyright: string;
  waived: boolean;
  undeclared: boolean;
  texts: LicenseText[];
  textProblem?: string;
}

type LockMeta = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  os?: unknown;
  cpu?: unknown;
};

type LockEntry = [string, string?, LockMeta?, string?];

interface Lock {
  workspaces: Record<
    string,
    {
      name?: string;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    }
  >;
  packages: Record<string, LockEntry>;
}

function parentKey(key: string): string {
  const parts = key.split("/");
  parts.pop();
  const last = parts[parts.length - 1];
  if (last?.startsWith("@")) parts.pop();
  return parts.join("/");
}

function resolveKey(lock: Lock, from: string, dep: string): string | undefined {
  let base = from;
  for (;;) {
    const candidate = base ? `${base}/${dep}` : dep;
    if (lock.packages[candidate]) return candidate;
    if (!base) return undefined;
    base = parentKey(base);
  }
}

function splitSpec(spec: string): { name: string; version: string } {
  const at = spec.lastIndexOf("@");
  return { name: spec.slice(0, at), version: spec.slice(at + 1) };
}

function manifestLicense(manifest: { license?: unknown; licenses?: unknown }): string | undefined {
  const field = manifest.license;
  if (typeof field === "string") return field;
  if (
    field &&
    typeof field === "object" &&
    typeof (field as { type?: unknown }).type === "string"
  ) {
    return (field as { type: string }).type;
  }
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses
      .map((entry) => (entry as { type?: unknown }).type)
      .filter((type): type is string => typeof type === "string");
    if (types.length > 0)
      return types.length === 1 ? (types[0] as string) : `(${types.join(" OR ")})`;
  }
  return undefined;
}

function findManifest(root: string, name: string, version: string): string | undefined {
  const store = resolve(root, "node_modules", ".bun");
  if (existsSync(store)) {
    const prefix = `${name.replace("/", "+")}@${version}`;
    const dirs = readdirSync(store)
      .filter((d) => d === prefix || d.startsWith(`${prefix}+`))
      .sort();
    for (const dir of dirs) {
      const file = resolve(store, dir, "node_modules", name, "package.json");
      if (existsSync(file)) return file;
    }
  }
  const flat = resolve(root, "node_modules", name, "package.json");
  if (!existsSync(flat)) return undefined;
  const found = (JSON.parse(readFileSync(flat, "utf8")) as { version?: string }).version;
  if (found !== version) {
    throw new Error(
      `node_modules/${name} is ${found ?? "unversioned"} but bun.lock wants ${version}. Run "bun install".`,
    );
  }
  return flat;
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([-_.][^/]*)?$/i;
const CODE_EXT = /\.(c|m)?[jt]s$|\.json$|\.map$|\.css$/i;
const COPYRIGHT_LINE = /^\W*(copyright|©)\s+\S/i;
const YEAR_LINE = /^\W*(copyright|\(c\)|©)\s.*\d{4}/i;
const TEMPLATE_LINE =
  /^\W*copyright\s+(\[|<|notice\b|owner|holders?\b|law|and\b|license|statement)/i;

/** Licence and NOTICE files in a package, including vendored ones up to 3 levels down. */
function readTexts(dir: string, rel = "", depth = 0): LicenseText[] {
  const found: LicenseText[] = [];
  for (const entry of readdirSync(resolve(dir, rel), { withFileTypes: true }).sort((x, y) =>
    x.name.localeCompare(y.name),
  )) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (depth < 3 && entry.name !== "node_modules")
        found.push(...readTexts(dir, path, depth + 1));
    } else if (entry.isFile() && LICENSE_FILE.test(entry.name) && !CODE_EXT.test(entry.name)) {
      const text = readFileSync(resolve(dir, path), "utf8")
        .replace(/\r\n?/g, "\n")
        .replace(/[ \t]+$/gm, "")
        .trim();
      if (text) {
        const kind = /^notice/i.test(entry.name) ? ("notice" as const) : ("licence" as const);
        found.push({ file: path, kind, text, root: rel === "" });
      }
    }
  }
  return found;
}

function findCopyright(texts: readonly LicenseText[]): string {
  const lines = texts
    .filter((t) => t.kind === "licence" && t.root)
    .flatMap((t) => t.text.split("\n").map((l) => l.trim()));
  const line =
    lines.find((l) => YEAR_LINE.test(l) && !TEMPLATE_LINE.test(l)) ??
    lines.find((l) => COPYRIGHT_LINE.test(l) && !TEMPLATE_LINE.test(l)) ??
    "";
  return line
    .replace(/\s*<[^>]*@[^>]*>/g, "")
    .replace(/^\W+/, "")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "/")
    .trim();
}

export function collectShippedPackages(root: string): ShippedPackage[] {
  const lock = Bun.JSONC.parse(readFileSync(resolve(root, "bun.lock"), "utf8")) as Lock;
  const seen = new Set<string>();
  const optionalOnly = new Set<string>();
  const queue: string[] = [];

  const enqueue = (
    from: string,
    deps: Record<string, string> | undefined,
    mode: "required" | "optional" = "required",
  ) => {
    for (const dep of Object.keys(deps ?? {})) {
      const key = resolveKey(lock, from, dep);
      if (!key) {
        if (mode === "optional") continue;
        throw new Error(`bun.lock: cannot resolve "${dep}" required by "${from || "workspace"}"`);
      }
      const meta = (lock.packages[key] as LockEntry)[2];
      if (mode === "optional" && (meta?.os !== undefined || meta?.cpu !== undefined)) continue;
      if (seen.has(key)) {
        if (mode !== "optional") optionalOnly.delete(key);
        continue;
      }
      seen.add(key);
      if (mode === "optional") optionalOnly.add(key);
      queue.push(key);
    }
  };

  for (const workspace of Object.values(lock.workspaces)) {
    if (!workspace.name) continue;
    enqueue(workspace.name, workspace.dependencies);
    enqueue(workspace.name, workspace.optionalDependencies, "optional");
  }
  while (queue.length > 0) {
    const key = queue.shift() as string;
    const meta = (lock.packages[key] as LockEntry)[2];
    enqueue(key, meta?.dependencies);
    enqueue(key, meta?.optionalDependencies, "optional");
  }

  const result = new Map<string, ShippedPackage>();
  for (const key of seen) {
    const { name, version } = splitSpec((lock.packages[key] as LockEntry)[0]);
    if (version.startsWith("workspace:")) continue;
    const manifestFile = findManifest(root, name, version);
    if (!manifestFile) {
      throw new Error(`${name}@${version} is in bun.lock but not installed. Run "bun install".`);
    }
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
    if (optionalOnly.has(key) && (manifest.os !== undefined || manifest.cpu !== undefined))
      continue;
    const declared = manifestLicense(manifest);
    const exception = LICENSE_EXCEPTIONS[`${name}@${version}`];
    const useException = exception !== undefined && declared === undefined;
    const license = useException ? exception.license : (declared ?? "UNKNOWN");
    const waived = exception?.allowed === true && license === exception.license;
    const texts = readTexts(resolve(manifestFile, ".."));
    const overrideName = `${name.replace("/", "+")}@${version}.txt`;
    const overrideFile = resolve(root, "licenses", "overrides", overrideName);
    const hasOwn = texts.some((t) => t.kind === "licence" && t.root);
    const override = existsSync(overrideFile)
      ? readFileSync(overrideFile, "utf8").replace(/\r\n?/g, "\n").trim()
      : undefined;
    if (!hasOwn && override) {
      texts.push({
        file: `licenses/overrides/${overrideName}`,
        kind: "licence",
        text: override,
        root: true,
      });
    }
    const pkg: ShippedPackage = {
      name,
      version,
      license,
      copyright: (useException ? exception.copyright : undefined) ?? findCopyright(texts),
      waived,
      undeclared: declared === undefined && !useException,
      texts,
    };
    if (!hasOwn && !override) {
      pkg.textProblem = `${name}@${version} ships no licence file; ${override === "" ? "the override is empty, replace it with" : "add"} a reviewed upstream notice at licenses/overrides/${overrideName}`;
    }
    result.set(`${name}@${version}`, pkg);
  }
  return [...result.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

class SpdxSyntaxError extends Error {}

/** True when a well-formed SPDX expression is satisfiable using only allowed licences. */
export function isAllowed(
  expression: string,
  allowed: ReadonlySet<string> = ALLOWED_LICENSES,
): boolean {
  const tokens = expression
    .replace(/([()])/g, " $1 ")
    .split(/\s+/)
    .filter(Boolean);
  let pos = 0;
  const reserved = ["AND", "OR", "WITH"];
  const isId = (token: string) => /^[A-Za-z0-9.-]+\+?$/.test(token) && !reserved.includes(token);
  const isException = (token: string) =>
    /^[A-Za-z0-9.-]+$/.test(token) && !reserved.includes(token);
  const fail = (): never => {
    throw new SpdxSyntaxError(expression);
  };
  const parseOr = (): boolean => {
    let value = parseAnd();
    while (tokens[pos] === "OR") {
      pos++;
      const rhs = parseAnd();
      value = value || rhs;
    }
    return value;
  };
  const parseAnd = (): boolean => {
    let value = parseAtom();
    while (tokens[pos] === "AND") {
      pos++;
      const rhs = parseAtom();
      value = value && rhs;
    }
    return value;
  };
  const parseAtom = (): boolean => {
    const token = tokens[pos++];
    if (token === undefined || ["OR", "AND", "WITH", ")"].includes(token)) return fail();
    if (token === "(") {
      const value = parseOr();
      if (tokens[pos++] !== ")") fail();
      return value;
    }
    if (!isId(token)) fail();
    if (tokens[pos] === "WITH") {
      pos++;
      const exception = tokens[pos++];
      if (exception === undefined || !isException(exception)) return fail();
      return allowed.has(token) && ALLOWED_WITH.has(`${token} WITH ${exception}`);
    }
    return allowed.has(token);
  };
  try {
    const value = parseOr();
    if (pos !== tokens.length) fail();
    return value;
  } catch (error) {
    if (error instanceof SpdxSyntaxError) return false;
    throw error;
  }
}

export function renderTable(packages: readonly ShippedPackage[]): string {
  const rows = packages.map((p) => `| ${p.name} | ${p.version} | ${p.license} | ${p.copyright} |`);
  return ["| Package | Version | Licence | Copyright |", "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

export function renderLicenses(packages: readonly ShippedPackage[]): string {
  const groups = new Map<string, { title: string; entries: string[]; text: string }>();
  const add = (key: string, title: string, text: string, entry: string) => {
    const group = groups.get(key) ?? { title, entries: [], text };
    group.entries.push(entry);
    groups.set(key, group);
  };
  for (const p of packages) {
    const id = `${p.name}@${p.version}`;
    for (const t of p.texts) {
      const title =
        t.kind === "notice"
          ? "NOTICE text, reproduced as required by the licence of these packages:"
          : "These packages are distributed under the licence text below:";
      add(`${t.kind}\0${t.text}`, title, t.text, `${id} (${t.file})`);
    }
  }
  const order = (key: string) => (key.startsWith("licence") ? 0 : 1);
  const sorted = [...groups.entries()].sort(
    ([ka, a], [kb, b]) =>
      order(ka) - order(kb) || (a.entries[0] ?? "").localeCompare(b.entries[0] ?? ""),
  );
  const rule = "=".repeat(78);
  const body = sorted.map(
    ([, g]) =>
      `${rule}\n${g.title}\n\n${g.entries.map((e) => `  - ${e}`).join("\n")}\n\n${"-".repeat(78)}\n\n${g.text}\n`,
  );
  return `THIRD-PARTY LICENSES\n\nGenerated by scripts/build-notices.ts. Do not edit.\nLicence texts and NOTICE files of the third-party npm packages that Miravo\nships. The package list and licences are in THIRD_PARTY_NOTICES.md.\n\n${body.join("\n")}`;
}

export function licenseProblems(packages: readonly ShippedPackage[]): string[] {
  const problems: string[] = [];
  for (const pkg of packages) {
    const id = `${pkg.name}@${pkg.version}`;
    if (!isAllowed(pkg.license) && !pkg.waived) {
      const hint = pkg.undeclared
        ? "has no usable licence field; review it, then add a LICENSE_EXCEPTIONS entry keyed by name@version"
        : `has licence "${pkg.license}", which is not on the allowlist; if acceptable after review, add a LICENSE_EXCEPTIONS entry keyed by name@version`;
      problems.push(`${id} ${hint}`);
    }
    if (pkg.textProblem) problems.push(pkg.textProblem);
  }
  return problems;
}

if (import.meta.path === Bun.main) {
  const repoRoot = resolve(import.meta.dir, "..");
  const fixtureIdx = process.argv.indexOf("--fixture");
  const root = fixtureIdx === -1 ? repoRoot : resolve(process.argv[fixtureIdx + 1] ?? "");
  try {
    const problems = licenseProblems(collectShippedPackages(root));
    for (const problem of problems) console.error(`check:notices: ${problem}`);
    if (problems.length > 0) process.exit(1);
    console.log("check:notices: ok");
  } catch (error) {
    console.error(`check:notices: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
