import { readdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { ContentCatalog } from "@miravo/core";
import { loadAssetModel, loadTemplate, validateFullTemplate } from "@miravo/core";
import type { Diagnostic } from "@miravo/core/lint/types";
import type { ResolvedTemplateBundle, ValidationIssue } from "@miravo/shared";
import {
  ASSET_MODEL_FILE_EXTENSION,
  ConfigValidationError,
  resolveTemplateLimits,
} from "@miravo/shared";
import { colors } from "consola/utils";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { displayPath } from "../lib/display-path.ts";
import { createCatalog } from "../lib/template-locator.ts";
import { writeOutput } from "../logger.ts";
import { formatTable } from "../output.ts";

const EXIT_CODE_VALIDATION_FAILED = 3;

interface ValidateOptions {
  readonly json?: boolean;
}

export function registerValidateCommand(program: MiravoCommand): void {
  program
    .command("validate [id]")
    .description("Validate a template bundle against the schema")
    .notes("Checks entry and model schemas, model references, and referenced-model compilation.")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo validate", "Validate the bundle in the current folder"],
      ["miravo validate smart-factory", "Validate a bundle by ID"],
      ["miravo validate smart-factory --json", "Print the result as JSON"],
    ])
    .action(async (id: string | undefined, options: ValidateOptions) => {
      await validateAction(id, options);
    });
}

async function validateAction(id: string | undefined, options: ValidateOptions): Promise<void> {
  try {
    const catalog = createCatalog();
    const bundle = await catalog.resolveTemplateBundle(id ?? process.cwd());
    const searchPaths = await getValidationSearchPaths(catalog, bundle);
    const result = await validateFullTemplate(bundle.entryPath, searchPaths);
    const diagnostics = dedupeDiagnostics([
      ...result.issues.map((issue) =>
        toDiagnostic(issue, bundle.bundleRoot, relative(bundle.bundleRoot, result.templatePath)),
      ),
      ...(await validateSiblingAssetModelFiles(bundle)),
    ]);
    const valid = diagnostics.every((diagnostic) => diagnostic.severity !== "error");

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            valid,
            bundleId: bundle.id,
            source: bundle.source,
            entryPath: result.templatePath,
            diagnostics,
          },
          null,
          2,
        )}\n`,
      );
    } else if (diagnostics.length === 0) {
      writeOutput(`  ${colors.green("valid")} ${bundle.id}`);
    } else {
      writeOutput(
        `  ${valid ? colors.yellow("valid with warnings") : colors.red("invalid")} ${bundle.id}`,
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
            file: formatDiagnosticFile(diagnostic.file, diagnostic.line),
            message: diagnostic.message,
            hint: diagnostic.hint ?? "",
          })),
        ),
      );
    }

    if (!valid) {
      process.exitCode = EXIT_CODE_VALIDATION_FAILED;
    }
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function getValidationSearchPaths(
  catalog: ContentCatalog,
  bundle: ResolvedTemplateBundle,
): Promise<readonly string[]> {
  const paths = new Set<string>([bundle.bundleRoot]);
  for (const model of await catalog.listBuiltinModels()) {
    paths.add(dirname(model.path));
  }
  return [...paths];
}

async function validateSiblingAssetModelFiles(
  bundle: ResolvedTemplateBundle,
): Promise<readonly Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  let limits: ReturnType<typeof resolveTemplateLimits>;
  try {
    const template = await loadTemplate(bundle.entryPath);
    limits = resolveTemplateLimits(template);
  } catch {
    limits = resolveTemplateLimits({});
  }
  const entries = (await readdir(bundle.bundleRoot, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(ASSET_MODEL_FILE_EXTENSION)) continue;
    const filePath = join(bundle.bundleRoot, entry.name);
    const relativePath = relative(bundle.bundleRoot, filePath);
    try {
      const model = await loadAssetModel(filePath, {
        maxMembersPerModel: limits.maxMembersPerModel,
      });
      const fileName = basename(filePath, ASSET_MODEL_FILE_EXTENSION);
      if (fileName !== model.model.name) {
        diagnostics.push({
          file: relativePath,
          severity: "error",
          code: "MODEL_FILENAME_MISMATCH",
          category: "correctness",
          message: `Asset filename "${entry.name}" does not match model.name "${model.model.name}".`,
          hint: `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${fileName}".`,
        });
      }
    } catch (error) {
      if (error instanceof ConfigValidationError && error.diagnostics.length > 0) {
        diagnostics.push(
          ...error.diagnostics.map((d) => ({
            file: relativePath,
            line: d.line,
            severity: "error" as const,
            code: d.code ?? "SCHEMA_VALIDATION",
            category: d.category ?? ("correctness" as const),
            message: d.message,
            hint: d.hint,
          })),
        );
        continue;
      }
      diagnostics.push({
        file: relativePath,
        severity: "error",
        code: "MODEL_VALIDATION",
        category: "correctness",
        message: `Asset file "${entry.name}" is invalid: ${error instanceof Error ? error.message : String(error)}`,
        hint: "Fix the asset model schema before validation can pass.",
      });
    }
  }
  return diagnostics;
}

function toDiagnostic(
  issue: ValidationIssue,
  bundleRoot: string,
  templateFile: string,
): Diagnostic {
  const inBundle = issue.file?.startsWith(`${bundleRoot}/`) ?? true;
  const file = issue.file
    ? inBundle
      ? relative(bundleRoot, issue.file)
      : issue.file
    : templateFile;
  return {
    file,
    ...(issue.line === undefined ? {} : { line: issue.line }),
    severity: issue.severity,
    code: "TEMPLATE_VALIDATION",
    category: "correctness",
    message: issue.message,
    hint: issue.fix,
  };
}

function dedupeDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter((d) => {
    const key = `${d.file}\u0000${d.line ?? ""}\u0000${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function formatDiagnosticFile(file: string, line?: number): string {
  const shown = file.startsWith("/") ? displayPath(file) : file;
  return line === undefined ? shown : `${shown}:${line}`;
}
