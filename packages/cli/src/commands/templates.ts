import { rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { loadTemplate, resolveMiravoHome } from "@miravo/core";
import { MiravoError, TEMPLATE_FILE_EXTENSION, TemplateBundleSource } from "@miravo/shared";
import { Option } from "commander";
import { colors } from "consola/utils";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { confirmDestructiveAction } from "../lib/confirm.ts";
import {
  isForeignRuntime,
  isPidAlive,
  readDetachedRuntime,
  removeDetachedRuntimeIfMatches,
} from "../lib/detached-runtime.ts";
import { displayPath } from "../lib/display-path.ts";
import {
  groupTemplatesByCategory,
  isStressBenchmarkTemplate,
  sortTemplatesByCategoryAndName,
} from "../lib/template-category.ts";
import {
  type CatalogTemplateWithSource,
  createCatalog,
  isTemplatePathLike,
  listCatalogTemplates,
} from "../lib/template-locator.ts";
import { collectReferencedModels } from "../lib/template-utils.ts";
import { writeOutput, writeStatus } from "../logger.ts";
import { formatKeyValue, formatTable } from "../output.ts";

export function registerTemplatesCommand(program: MiravoCommand): void {
  const templates = program
    .command("templates")
    .description("Manage template bundles")
    .examples([
      ["miravo templates list", "List all templates"],
      ["miravo templates inspect water-treatment", "Show a template"],
    ]);

  templates
    .command("list")
    .description("List available templates")
    .addOption(
      new Option("--source <source>", "Only templates from this source").choices(TEMPLATE_SOURCES),
    )
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo templates list", "List all templates"],
      ["miravo templates list --source builtin --json", "List built-in templates as JSON"],
    ])
    .action(async (options: TemplateListOptions) => {
      await templatesListAction(options);
    });

  templates
    .command("remove <idNameOrPath>")
    .description("Delete a template bundle from disk")
    .option("--purge-state", "Also delete the saved state file")
    .option("-y, --yes", "Skip the confirmation prompt")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo templates remove packaging-line", "Confirm, then delete the bundle"],
      ["miravo templates remove packaging-line --yes", "Skip the confirmation prompt"],
      ["miravo templates remove ./my-bundle --yes", "Remove a bundle by path"],
      ["miravo templates remove packaging-line --purge-state", "Also delete the saved state file"],
    ])
    .action(async (idNameOrPath: string, options: TemplateRemoveOptions) => {
      await templatesRemoveAction(idNameOrPath, options);
    });

  templates
    .command("inspect <idNameOrPath>")
    .description("Show a template's topology and models")
    .option("--raw", "Print the raw YAML")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo templates inspect water-treatment", "Show a template"],
      ["miravo templates inspect water-treatment --json", "Print JSON"],
      ["miravo templates inspect water-treatment --raw", "Print the raw YAML"],
    ])
    .action(async (idNameOrPath: string, options: TemplateInspectOptions) => {
      await templatesInspectAction(idNameOrPath, options);
    });
}

const TEMPLATE_SOURCES = ["builtin", "personal", "namespace", "cwd"] as const;

interface TemplateListOptions {
  readonly source?: (typeof TEMPLATE_SOURCES)[number];
  readonly json?: boolean;
}

interface TemplateInspectOptions {
  readonly raw?: boolean;
  readonly json?: boolean;
}

interface TemplateRemoveOptions {
  readonly purgeState?: boolean;
  readonly yes?: boolean;
  readonly json?: boolean;
}

async function templatesListAction(options: TemplateListOptions): Promise<void> {
  try {
    const catalog = createCatalog();
    const all = (await listCatalogTemplates(catalog)).filter(
      (t) => options.source === undefined || t.source.kind === options.source,
    );
    const builtinTemplates = all.filter(
      (t) => t.source.kind === "builtin" && !isStressBenchmarkTemplate(t.id),
    );
    const localTemplates: CatalogTemplateWithSource[] = all.filter(
      (t) => t.source.kind !== "builtin",
    );

    if (builtinTemplates.length === 0 && localTemplates.length === 0) {
      if (options.json) {
        process.stdout.write("[]\n");
        return;
      }
      writeOutput("No templates found.");
      return;
    }

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify([...builtinTemplates, ...localTemplates], null, 2)}\n`,
      );
      return;
    }

    const headers = {
      id: colors.dim("ID"),
      name: colors.dim("Name"),
      areas: colors.dim("Areas"),
      assignments: colors.dim("Assignments"),
      models: colors.dim("Models"),
      assets: colors.dim("Assets"),
      source: colors.dim("Source"),
    };

    const renderTemplateTable = (templates: readonly CatalogTemplateWithSource[]): string =>
      formatTable(
        headers,
        templates.map((template) => ({
          id: colors.bold(template.id),
          name: colors.cyan(template.name),
          areas: String(template.areaCount),
          assignments: String(template.assetAssignmentCount),
          models: String(template.uniqueModelCount),
          assets: String(template.totalAssetCount),
          source: colors.dim(template.source.kind),
        })),
      );

    const renderSection = (
      label: string,
      templates: readonly CatalogTemplateWithSource[],
    ): void => {
      if (templates.length === 0) return;
      writeOutput();
      writeOutput(`  ${colors.bold(`${label}:`)}`);
      writeOutput(renderTemplateTable(templates));
    };

    const sortedBuiltinTemplates = sortTemplatesByCategoryAndName(builtinTemplates);
    const groupedBuiltinTemplates = groupTemplatesByCategory(sortedBuiltinTemplates);
    if (groupedBuiltinTemplates.length > 0) {
      writeOutput();
      writeOutput(`  ${colors.bold("Built-in:")}`);
      groupedBuiltinTemplates.forEach((group, idx) => {
        writeOutput(`  ${colors.dim(group.category)}`);
        writeOutput(renderTemplateTable(group.templates));
        if (idx < groupedBuiltinTemplates.length - 1) {
          writeOutput();
        }
      });
    }

    const sortedLocalTemplates = [...localTemplates].sort((a, b) => a.name.localeCompare(b.name));
    renderSection("Local", sortedLocalTemplates);

    writeOutput();
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function templatesInspectAction(
  idNameOrPath: string,
  options: TemplateInspectOptions,
): Promise<void> {
  try {
    if (options.raw && options.json) {
      throw new MiravoError(
        "Cannot combine --raw with --json for template inspection.",
        "Choose either --raw to print YAML or --json to print structured metadata.",
      );
    }

    const catalog = createCatalog();
    const bundle = await catalog.resolveTemplateBundle(idNameOrPath);
    const resolvedPath = bundle.entryPath;
    const sourceLabel = bundle.source;

    if (options.raw) {
      const rawText = await Bun.file(resolvedPath).text();
      process.stdout.write(rawText);
      return;
    }

    const template = await loadTemplate(resolvedPath);
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            id: bundle.id,
            sourcePath: resolvedPath,
            sourceLabel,
            path: bundle.bundleRoot,
            entryPath: resolvedPath,
            template,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }
    writeOutput(formatTemplateInspect(template, resolvedPath, sourceLabel));
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function templatesRemoveAction(
  idNameOrPath: string,
  options: TemplateRemoveOptions,
): Promise<void> {
  try {
    const catalog = createCatalog();
    const target = await resolveRemovalTarget(catalog, idNameOrPath);

    if (target.source.kind === TemplateBundleSource.Builtin) {
      throw new MiravoError(
        `Template bundle "${target.id}" is built-in and cannot be removed.`,
        "Built-in template bundles are read-only. Fork it with 'miravo init <name> --from <id>' to make a writable copy.",
      );
    }

    const bundle = await catalog.resolveTemplateBundle(target.source.path);
    const bundleRoot = bundle.bundleRoot;
    const entryPath = bundle.entryPath;

    const pointer = await readDetachedRuntime();
    if (pointer?.templatePath && resolve(pointer.templatePath) === resolve(entryPath)) {
      if (isForeignRuntime(pointer) || isPidAlive(pointer.pid)) {
        throw new MiravoError(
          `Template bundle "${target.id}" is the start template of the running factory (PID ${pointer.pid}, host '${pointer.hostname ?? "unknown"}').`,
          "Run 'miravo stop' before removing this template bundle.",
        );
      }
      await removeDetachedRuntimeIfMatches(pointer);
    }

    const template = await loadTemplate(entryPath);
    const runtimeName = resolveRuntimeNameFromTemplate(template, target.id);
    const stateFilePath = `${resolveMiravoHome()}/state/${runtimeName}.json`;
    const stateFileExists = await Bun.file(stateFilePath).exists();
    const willRemoveStateFile = options.purgeState === true && stateFileExists;

    const summary: TemplateRemoveSummary = {
      id: target.id,
      bundleRoot: bundleRoot,
      stateFilePath,
      stateFileExists,
      stateFileRemoved: willRemoveStateFile,
    };

    if (!options.json) {
      writeStatus(`Will delete template bundle folder: ${bundleRoot}`);
      if (willRemoveStateFile) {
        writeStatus(`Will delete saved state file: ${stateFilePath}`);
      } else if (stateFileExists) {
        writeStatus(
          `Will keep saved state file: ${stateFilePath} (pass --purge-state to delete it)`,
        );
      }
    }

    const confirmed = await confirmDestructiveAction({
      message: `Remove template bundle "${target.id}" at ${bundleRoot}?`,
      yes: options.yes,
      command: `miravo templates remove ${idNameOrPath}`,
    });
    if (!confirmed) return;

    await rm(bundleRoot, { recursive: true, force: true });
    if (willRemoveStateFile) {
      await rm(stateFilePath, { force: true });
    }

    if (options.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return;
    }

    writeOutput(`Removed template bundle "${target.id}" (${bundleRoot}).`);
    if (willRemoveStateFile) {
      writeOutput(`Removed saved state file at ${stateFilePath}.`);
    } else if (stateFileExists) {
      writeOutput(`Kept saved state file at ${stateFilePath}.`);
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function resolveRemovalTarget(
  catalog: ReturnType<typeof createCatalog>,
  idNameOrPath: string,
): Promise<RemovalTarget> {
  if (isTemplatePathLike(idNameOrPath)) {
    const bundle = await catalog.resolveTemplateBundle(idNameOrPath);
    return {
      id: bundle.id,
      source: { kind: bundle.source, path: bundle.bundleRoot },
    };
  }

  const all = await listCatalogTemplates(catalog);
  const matches = all.filter((entry) => entry.id === idNameOrPath);

  if (matches.length === 0) {
    throw new MiravoError(
      `Template bundle "${idNameOrPath}" not found.`,
      "Run 'miravo templates list' to see discoverable template bundles.",
    );
  }

  if (matches.length > 1) {
    const sources = matches
      .map((match) => `${match.source.kind} (${match.source.path})`)
      .join(", ");
    throw new MiravoError(
      `Template bundle "${idNameOrPath}" resolves to multiple sources: ${sources}.`,
      "Pass an absolute path to disambiguate, or rename one of the colliding template bundles.",
    );
  }

  const target = matches[0];
  if (!target) {
    throw new MiravoError(
      `Template bundle "${idNameOrPath}" not found.`,
      "Run 'miravo templates list' to see discoverable template bundles.",
    );
  }
  return target;
}

interface RemovalTarget {
  readonly id: string;
  readonly source: { readonly kind: TemplateBundleSource; readonly path: string };
}

interface TemplateRemoveSummary {
  readonly id: string;
  readonly bundleRoot: string;
  readonly stateFilePath: string;
  readonly stateFileExists: boolean;
  readonly stateFileRemoved: boolean;
}

function resolveRuntimeNameFromTemplate(
  template: import("@miravo/shared").MiravoTemplate,
  fallbackId: string,
): string {
  const namespace = template.namespace;
  if (namespace) {
    if ("enterprise" in namespace) {
      return `${namespace.enterprise}-${namespace.site}`.toLowerCase();
    }
    return namespace.prefix.toLowerCase();
  }
  return fallbackId.toLowerCase();
}

export function formatTemplateInspect(
  template: import("@miravo/shared").MiravoTemplate,
  sourcePath: string,
  sourceLabel: string,
): string {
  const lines: string[] = [];

  if (template.description) {
    lines.push(
      `  ${colors.cyan(colors.bold(template.name))} ${colors.dim("\u2014")} ${template.description}`,
    );
  } else {
    lines.push(`  ${colors.cyan(colors.bold(template.name))}`);
  }
  lines.push("");

  const totalLineCount = template.areas.reduce((sum, area) => sum + area.lines.length, 0);
  const assetAssignmentCount = template.areas.reduce(
    (sum, area) => sum + area.lines.reduce((lineSum, line) => lineSum + line.assets.length, 0),
    0,
  );
  const totalAssetCount = template.areas.reduce(
    (sum, area) =>
      sum +
      area.lines.reduce(
        (lineSum, line) => lineSum + line.assets.reduce((t, assignment) => t + assignment.count, 0),
        0,
      ),
    0,
  );

  const referencedModels = collectReferencedModels(template);

  const namespace = template.namespace
    ? "enterprise" in template.namespace
      ? `${template.namespace.enterprise}/${template.namespace.site}`
      : template.namespace.prefix
    : colors.dim("none");

  const protocols = template.protocols
    ? Object.keys(template.protocols).join(", ")
    : colors.dim("none");
  const relPath = displayPath(sourcePath);
  const templateId = basename(sourcePath, TEMPLATE_FILE_EXTENSION);

  const settings = template.settings;
  const settingsSummary = settings
    ? `tick ${settings.tick_interval_ms}ms · speed ${settings.time_multiplier}x${settings.seed !== undefined ? ` · seed ${settings.seed}` : ""}`
    : colors.dim("defaults");

  lines.push(
    formatKeyValue([
      [colors.dim("Source"), `${sourceLabel} ${colors.gray(`(${relPath})`)}`],
      [colors.dim("Template ID"), colors.bold(templateId)],
      [colors.dim("Namespace"), namespace],
      [colors.dim("Areas"), String(template.areas.length)],
      [colors.dim("Lines"), String(totalLineCount)],
      [colors.dim("Asset assignments"), String(assetAssignmentCount)],
      [colors.dim("Total assets"), String(totalAssetCount)],
      [colors.dim("Referenced models"), String(referencedModels.size)],
      [colors.dim("Protocols"), protocols],
      [colors.dim("Settings"), settingsSummary],
    ]),
  );

  lines.push("");
  lines.push(`  ${colors.bold("Areas:")}`);
  lines.push(
    formatTable(
      {
        area: colors.dim("Area"),
        lines: colors.dim("Lines"),
        assignments: colors.dim("Assignments"),
        assets: colors.dim("Assets"),
        models: colors.dim("Models"),
      },
      template.areas.map((area) => {
        const assignments = area.lines.reduce((sum, line) => sum + line.assets.length, 0);
        const assetCount = area.lines.reduce(
          (sum, line) => sum + line.assets.reduce((acc, assignment) => acc + assignment.count, 0),
          0,
        );
        const modelNames = new Set<string>();
        for (const line of area.lines) {
          for (const assignment of line.assets) {
            modelNames.add(assignment.model);
          }
        }

        return {
          area: area.name,
          lines: String(area.lines.length),
          assignments: String(assignments),
          assets: String(assetCount),
          models: [...modelNames].join(", "),
        };
      }),
    ),
  );

  return lines.join("\n");
}
