import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isCancel, select } from "@clack/prompts";
import type { ContentCatalog } from "@miravo/core";
import { parseTemplateText } from "@miravo/core";
import type { EngineCommand } from "@miravo/shared";
import {
  CONTROL_CMD_TIMEOUT_MS,
  ConfigNotFoundError,
  MiravoError,
  templateIdFor,
} from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { confirmDestructiveAction } from "../lib/confirm.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";
import { isStressBenchmarkTemplate } from "../lib/template-category.ts";
import {
  type CatalogTemplateWithSource,
  createCatalog,
  discoverPreferredLocalTemplates,
  listCatalogTemplates,
  resolveTemplateIdentifier,
} from "../lib/template-locator.ts";
import { writeOutput, writeStatus } from "../logger.ts";

interface LoadOptions {
  readonly template?: string;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  readonly yes?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerLoadCommand(program: MiravoCommand): void {
  program
    .command("load")
    .description("Load templates into the running factory")
    .option(
      "-t, --template <id|name|path,...>",
      "Templates to load, or - for stdin [env: MIRAVO_TEMPLATE]",
    )
    .option("--dry-run", "Show what would load without loading it")
    .option("--json", "Machine-readable JSON output")
    .option("-y, --yes", "Skip the confirmation prompt", false)
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo load -t - < my.miravo.yaml", "Read the template from stdin"],
      ["miravo load -t smart-factory", "Load a built-in template"],
      ["miravo load -t ./extra.miravo.yaml", "Load a template file"],
      ["miravo load -t smart-factory,water-treatment", "Load two templates"],
      ["miravo load --dry-run -t smart-factory", "Preview without loading"],
      ["miravo load", "Load an auto-detected template"],
    ])
    .notes("A template loads once. To load it again, unload it first.")
    .action(async (options: LoadOptions) => {
      const tempPaths: string[] = [];
      try {
        const catalog = createCatalog();
        const templateIdentifier = options.template ?? Bun.env["MIRAVO_TEMPLATE"];

        let templatePaths: string[];
        if (templateIdentifier !== undefined) {
          const identifiers = templateIdentifier
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const stdinCount = identifiers.filter((id) => id === "-").length;
          if (stdinCount > 1) {
            throw new MiravoError(
              "Template stdin marker '-' can only be used once per load command.",
              "Pass a single '-' value, or write stdin to a file and reference that file path.",
            );
          }
          templatePaths = await Promise.all(
            identifiers.map((id) => resolveLoadTemplateInput(id, catalog, tempPaths)),
          );
        } else {
          const path = await resolveLoadTemplatePath(catalog);
          templatePaths = [path];
        }

        if (options.dryRun) {
          const preview = { command: "loadTemplate", templatePaths, dryRun: true };
          if (options.json) {
            process.stdout.write(`${JSON.stringify(preview, null, 2)}\n`);
          } else {
            writeOutput("Would load:");
            for (const templatePath of preview.templatePaths) {
              writeOutput(`  ${templatePath}`);
            }
          }
          return;
        }

        const confirmed = await confirmDestructiveAction({
          yes: options.yes,
          command: "miravo load",
          message: `Load ${templatePaths.length} template(s) into the running factory?`,
        });
        if (!confirmed) return;

        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const collectJsonResults = options.json === true && templatePaths.length > 1;
        const results: Awaited<ReturnType<typeof executeAdminCommand>>[] = [];

        for (const templatePath of templatePaths) {
          const command: EngineCommand = { type: "loadTemplate", templatePath };
          const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
          if (collectJsonResults) {
            results.push(result);
            continue;
          }
          handleCommandResult(result, options.json);
        }
        if (collectJsonResults) {
          process.stdout.write(`${JSON.stringify({ results }, null, 2)}\n`);
          if (results.some((result) => !result.success)) {
            process.exitCode = 3;
          }
        }
      } catch (error) {
        handleCommandError(error, options.json);
      } finally {
        for (const tempPath of tempPaths) {
          await rm(tempPath, { recursive: true, force: true }).catch(() => {});
        }
      }
    });
}

async function resolveLoadTemplateInput(
  input: string,
  catalog: ContentCatalog,
  tempPaths: string[],
): Promise<string> {
  if (input !== "-") {
    return resolveTemplateIdentifier(input, catalog);
  }

  if (process.stdin.isTTY) {
    throw new MiravoError(
      "Template stdin marker '-' requires piped input.",
      "Pipe a .miravo.yaml document into the command, for example `cat template.miravo.yaml | miravo load -`.",
    );
  }

  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const rawText = Buffer.concat(chunks).toString("utf8");
  if (rawText.trim().length === 0) {
    throw new MiravoError(
      "No template data received on stdin.",
      "Pipe a non-empty .miravo.yaml document into `miravo load -`.",
    );
  }

  const templateId = templateIdFor({
    templateName: parseTemplateText(rawText, "<stdin>").name,
  });
  const tempDir = await mkdtemp(join(tmpdir(), "miravo-load-stdin-"));
  tempPaths.push(tempDir);
  const tempPath = join(tempDir, `${templateId}.miravo.yaml`);
  await Bun.write(tempPath, rawText);
  return tempPath;
}

async function resolveLoadTemplatePath(catalog: ContentCatalog): Promise<string> {
  const discovered = await discoverPreferredLocalTemplates(catalog);
  if (discovered.length === 1) {
    const first = discovered[0];
    if (first !== undefined) {
      writeStatus(`Using template ${first.name} (${first.path})`);
      return first.path;
    }
  }
  if (discovered.length > 1) {
    const names = discovered.map((t) => t.name).join(", ");
    throw new MiravoError(
      `Found ${discovered.length} templates: ${names}.`,
      "Use '--template <name|path>' to specify which template to use.",
    );
  }

  const allTemplates =
    (await listCatalogTemplates(catalog).catch(() => [] as CatalogTemplateWithSource[])) ?? [];
  const builtinTemplates = allTemplates.filter(
    (t) => t.source.kind === "builtin" && !isStressBenchmarkTemplate(t.id),
  );
  if (builtinTemplates.length > 0) {
    if (process.stdout.isTTY && process.stdin.isTTY) {
      return pickBuiltinTemplate(builtinTemplates);
    }
    const selected =
      builtinTemplates.find((t) => basename(t.path) === "smart-factory.miravo.yaml") ??
      builtinTemplates[0];
    if (selected !== undefined) {
      writeStatus(`No template specified. Using built-in "${selected.name}".`);
      writeStatus("Run 'miravo templates list' to see all options, or use --template <name|path>.");
      return selected.path;
    }
  }

  throw new ConfigNotFoundError(
    "No template found. Use 'miravo templates list' to find built-ins or pass 'miravo load --template <name|path>'.",
  );
}

async function pickBuiltinTemplate(
  templates: readonly CatalogTemplateWithSource[],
): Promise<string> {
  writeStatus("No template found in current directory.\n");

  const choice = await select({
    message: "Choose a built-in template to load:",
    options: templates.map((t) => ({
      value: t.path,
      label: t.name,
      hint: t.description ?? t.id,
    })),
    maxItems: 9,
  });

  if (isCancel(choice)) {
    process.exit(0);
  }

  writeStatus("Tip: use --template <id> to skip this prompt next time.");

  return choice as string;
}
