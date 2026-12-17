import { copyFile, mkdir, readdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import type { ResolvedTemplateBundle } from "@miravo/shared";
import {
  ASSET_MODEL_FILE_EXTENSION,
  IDENTIFIER_REGEX,
  MIRAVO_ATTRIBUTION,
  MiravoError,
  type MiravoTemplate,
  TEMPLATE_FILE_EXTENSION,
  TemplateBundleSource,
} from "@miravo/shared";
import { colors } from "consola/utils";
import { parseDocument, stringify } from "yaml";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { createCatalog } from "../lib/template-locator.ts";
import { writeOutput } from "../logger.ts";

const DEFAULT_SEED_MODEL = "ac-induction-motor";

interface InitOptions {
  readonly from?: string;
  readonly json?: boolean;
}

export function registerInitCommand(program: MiravoCommand): void {
  program
    .command("init [name]")
    .description("Create a template bundle")
    .notes(
      "With a name, writes $MIRAVO_HOME/templates/<name>/.\nWithout a name, writes into the current directory.",
    )
    .option("--from <src>", "Fork a built-in or namespace template bundle")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo init", "Create a bundle in the current folder"],
      ["miravo init packaging-line", "Create a named bundle"],
      ["miravo init packaging-line --from smart-factory", "Fork a built-in template"],
      ["miravo init packaging-line --from acme-corp/cnc-line", "Fork a namespace template"],
    ])
    .action(async (name: string | undefined, options: InitOptions) => {
      await initAction(name, options);
    });
}

async function initAction(name: string | undefined, options: InitOptions): Promise<void> {
  try {
    const bundleId = makeIdentifier(name ?? basename(process.cwd()), "template bundle name");
    const targetRoot = name ? join(resolveMiravoHome(), "templates", bundleId) : process.cwd();

    if (options.from) {
      const source = await resolveInitSource(options.from);
      await assertWritableTarget(targetRoot);
      await copyTemplateEntry(source, targetRoot, bundleId);
    } else {
      await assertWritableTarget(targetRoot);
      await writeBlankTemplateBundle(targetRoot, bundleId);
    }

    const entryPath = join(targetRoot, `${bundleId}${TEMPLATE_FILE_EXTENSION}`);
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ id: bundleId, root: targetRoot, entryPath }, null, 2)}\n`,
      );
      return;
    }

    writeOutput();
    writeOutput(`  ${colors.bold("Created template bundle:")} ${bundleId}`);
    writeOutput(`    ${entryPath}`);
    writeOutput();
    writeOutput("  Next");
    writeOutput(`    miravo validate ${name ? bundleId : ""}`.trimEnd());
    writeOutput(`    miravo start -t ${bundleId}`);
    writeOutput();
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function resolveInitSource(src: string): Promise<ResolvedTemplateBundle> {
  const catalog = createCatalog();
  if (isAbsolute(src)) {
    return catalog.resolveTemplateBundle(src);
  }
  if (src.includes("/")) {
    return catalog.resolveTemplateBundle(src);
  }
  return catalog.resolveBuiltin(src);
}

async function assertWritableTarget(targetRoot: string): Promise<void> {
  const stats = await stat(targetRoot).catch(() => null);
  if (!stats) {
    await mkdir(targetRoot, { recursive: true });
    return;
  }
  if (!stats.isDirectory()) {
    throw new MiravoError(
      `Template bundle target "${targetRoot}" exists and is not a directory.`,
      "Remove the file or choose a different template bundle name.",
    );
  }
  const entries = await readdir(targetRoot);
  if (entries.length > 0) {
    throw new MiravoError(
      `Template bundle target "${targetRoot}" is not empty.`,
      "Choose a new template bundle name, or run miravo init from an empty folder.",
    );
  }
}

async function copyTemplateEntry(
  source: ResolvedTemplateBundle,
  targetRoot: string,
  targetEnvId: string,
): Promise<void> {
  const raw = await Bun.file(source.entryPath).text();
  const doc = parseDocument(raw);

  if (doc.errors.length > 0) {
    throw new MiravoError(
      `Cannot fork "${source.id}": entry has YAML errors.`,
      "Fix the source entry before forking.",
    );
  }

  const title = toTitle(targetEnvId);
  doc.set("name", title);
  doc.set("namespace", { prefix: targetEnvId });
  doc.commentBefore = ` ${title} — forked from ${source.id}\n ${MIRAVO_ATTRIBUTION}`;

  await Bun.write(join(targetRoot, `${targetEnvId}${TEMPLATE_FILE_EXTENSION}`), doc.toString());
  await copySiblingAssetModelFiles(source, targetRoot);
}

async function copySiblingAssetModelFiles(
  source: ResolvedTemplateBundle,
  targetRoot: string,
): Promise<void> {
  if (source.source === TemplateBundleSource.Builtin) return;

  const entries = await readdir(source.bundleRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(ASSET_MODEL_FILE_EXTENSION)) continue;
    await copyFile(join(source.bundleRoot, entry.name), join(targetRoot, entry.name));
  }
}

async function writeBlankTemplateBundle(targetRoot: string, bundleId: string): Promise<void> {
  const title = toTitle(bundleId);
  const template: MiravoTemplate = {
    kind: "MiravoTemplate",
    version: "1",
    name: title,
    description: "Describe this factory in one sentence: what it makes and the faults it shows.",
    namespace: { prefix: bundleId },
    areas: [
      {
        name: "area",
        lines: [
          {
            name: "line",
            assets: [{ model: DEFAULT_SEED_MODEL, count: 2, variation: 0 }],
          },
        ],
      },
    ],
  };

  const header = `# ${title} — Miravo template bundle
# ${MIRAVO_ATTRIBUTION}
#
# Compose this template bundle by editing 'description' and 'assets' below.
# Models referenced here resolve to:
#   1. <model>.asset.yaml in this folder (sibling override), then
#   2. the built-in shared library.
#
# Quickstart:
#   miravo models list --source builtin              # see built-in models
#   miravo models add <name> --in ${bundleId} --from <builtin>   # add a model
#   miravo validate ${bundleId}                            # check schema and refs
#   miravo start -t ${bundleId}                            # run

`;

  await Bun.write(
    join(targetRoot, `${bundleId}${TEMPLATE_FILE_EXTENSION}`),
    header + stringify(template),
  );
}

function makeIdentifier(raw: string, label: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  if (!IDENTIFIER_REGEX.test(normalized)) {
    throw new MiravoError(
      `Invalid ${label} "${raw}".`,
      "Use 1-64 letters, numbers, underscores, or hyphens.",
    );
  }
  return normalized;
}

function toTitle(id: string): string {
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}
