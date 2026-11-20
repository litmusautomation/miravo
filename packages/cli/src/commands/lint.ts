import { basename } from "node:path";
import {
  loadAssetModel,
  loadTemplate,
  validateTemplateInputs,
  validateTemplateLifecycle,
  validateTemplateParameters,
} from "@miravo/core";
import { checkInputBindingUnits } from "@miravo/core/lint/input-units";
import { bundleRelativePath, runAllRealismRules } from "@miravo/core/lint/realism";
import type { Diagnostic, ParsedTemplateBundle } from "@miravo/core/lint/types";
import { TemplateBundleSource } from "@miravo/shared";
import { colors } from "consola/utils";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { createCatalog } from "../lib/template-locator.ts";
import { collectReferencedModels } from "../lib/template-utils.ts";
import { writeOutput } from "../logger.ts";
import { formatTable } from "../output.ts";

const EXIT_CODE_VALIDATION_FAILED = 3;

interface LintOptions {
  readonly strict?: boolean;
  readonly json?: boolean;
}

export function registerLintCommand(program: MiravoCommand): void {
  program
    .command("lint [id]")
    .description("Check a template bundle for realism")
    .option("--strict", "Exit with an error on warnings")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo lint", "Lint the bundle in the current folder"],
      ["miravo lint smart-factory --strict", "Fail on warnings"],
      ["miravo lint smart-factory --json", "Print the result as JSON"],
    ])
    .action(async (id: string | undefined, options: LintOptions) => {
      await lintAction(id, options);
    });
}

async function lintAction(id: string | undefined, options: LintOptions): Promise<void> {
  try {
    const { bundle, source } = await loadParsedTemplateBundle(id);
    const models = new Map(bundle.models.map(({ doc }) => [doc.model.name, doc]));
    const parameterIssues = [
      ...validateTemplateParameters(bundle.entry.doc, models, bundle.entry.path),
      ...validateTemplateInputs(bundle.entry.doc, models, bundle.entry.path),
      ...validateTemplateLifecycle(bundle.entry.doc, models, bundle.entry.path),
    ];
    const diagnostics: Diagnostic[] = [
      ...parameterIssues.map((issue) => ({
        file: bundleRelativePath(bundle.bundleRoot, bundle.entry.path),
        severity: issue.severity,
        code: "TEMPLATE_VALIDATION",
        category: "correctness" as const,
        message: issue.message,
        hint: issue.fix,
      })),
      ...checkTemplateBundleLayout(bundle),
      ...runAllRealismRules(ownedModelsOnly(bundle, source)),
      ...checkInputBindingUnits(bundle),
    ];
    const hasBlockingDiagnostics =
      diagnostics.some((diagnostic) => diagnostic.severity === "error") ||
      ((options.strict ?? false) && diagnostics.length > 0);

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            valid: !hasBlockingDiagnostics,
            bundleId: bundle.bundleId,
            source,
            entryPath: bundle.entry.path,
            diagnostics,
          },
          null,
          2,
        )}\n`,
      );
    } else if (diagnostics.length === 0) {
      writeOutput(`  ${colors.green("clean")} ${bundle.bundleId}`);
    } else {
      writeOutput(
        `  ${hasBlockingDiagnostics ? colors.red("failed") : colors.yellow("warnings")} ${bundle.bundleId}`,
      );
      writeOutput(
        formatTable(
          {
            severity: colors.dim("Severity"),
            file: colors.dim("File"),
            message: colors.dim("Message"),
            hint: colors.dim("Hint"),
          },
          diagnostics.map((diagnostic) => ({
            severity:
              diagnostic.severity === "error"
                ? colors.red(diagnostic.severity)
                : colors.yellow(diagnostic.severity),
            file:
              diagnostic.line === undefined
                ? diagnostic.file
                : `${diagnostic.file}:${diagnostic.line}`,
            message: diagnostic.message,
            hint: diagnostic.hint ?? "",
          })),
        ),
      );
    }

    if (hasBlockingDiagnostics) {
      process.exitCode = EXIT_CODE_VALIDATION_FAILED;
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function loadParsedTemplateBundle(
  id: string | undefined,
): Promise<{ readonly bundle: ParsedTemplateBundle; readonly source: TemplateBundleSource }> {
  const catalog = createCatalog();
  const bundle = await catalog.resolveTemplateBundle(id ?? process.cwd());
  const template = await loadTemplate(bundle.entryPath);
  const modelNames = [...collectReferencedModels(template)];
  return {
    source: bundle.source,
    bundle: {
      bundleId: bundle.id,
      bundleRoot: bundle.bundleRoot,
      entry: { path: bundle.entryPath, doc: template },
      models: await Promise.all(
        modelNames.map(async (modelName) => {
          const { path } = await catalog.resolveModelInBundle(bundle.entryPath, modelName);
          return { path, doc: await loadAssetModel(path) };
        }),
      ),
    },
  };
}

function ownedModelsOnly(
  bundle: ParsedTemplateBundle,
  source: TemplateBundleSource,
): ParsedTemplateBundle {
  if (source === TemplateBundleSource.Builtin) return bundle;
  return {
    ...bundle,
    models: bundle.models.filter(
      (model) => bundleRelativePath(bundle.bundleRoot, model.path) === basename(model.path),
    ),
  };
}

function checkTemplateBundleLayout(bundle: ParsedTemplateBundle): readonly Diagnostic[] {
  const folderName = basename(bundle.bundleRoot);
  const entryName = basename(bundle.entry.path, ".miravo.yaml");
  if (folderName === entryName) return [];
  return [
    {
      file: basename(bundle.entry.path),
      severity: "warning",
      code: "BUNDLE_LAYOUT_NAMING",
      category: "realism",
      message: `Template bundle folder "${folderName}" does not match entry file "${entryName}.miravo.yaml".`,
      hint: `Rename the folder to "${entryName}" when this template bundle is not intentionally project-scoped.`,
    },
  ];
}
