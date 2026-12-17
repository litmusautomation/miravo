import { mkdir, rm } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { loadAssetModel } from "@miravo/core";
import {
  ASSET_MODEL_FILE_EXTENSION,
  type AssetModel,
  AssetModelSchema,
  IDENTIFIER_REGEX,
  MIRAVO_ATTRIBUTION,
  MiravoError,
  type ResolvedTemplateBundle,
  TemplateBundleSource,
} from "@miravo/shared";
import { colors } from "consola/utils";
import { type Document, isMap, isSeq, parse, parseDocument, stringify, type YAMLSeq } from "yaml";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { displayPath } from "../lib/display-path.ts";
import { makeKindModel } from "../lib/model-scaffold.ts";
import { createCatalog } from "../lib/template-locator.ts";
import { writeOutput } from "../logger.ts";

interface AddOptions {
  readonly in?: string;
  readonly from?: string;
  readonly kind?: string;
  readonly json?: boolean;
}

export function registerModelsAddCommand(models: MiravoCommand): void {
  models
    .command("add <name>")
    .description("Add a blank, lean, or forked model to a template bundle")
    .option("--in <id>", "Template bundle ID [default: current folder]")
    .option("--from <src>", "Fork a built-in or namespace model (excludes --kind)")
    .option("--kind <kind>", "Scaffold rotating, thermal, or packaging; excludes --from")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo models add pump", "Add a blank model"],
      ["miravo models add pump --in packaging-line", "Add it to a named bundle"],
      ["miravo models add mixer --in my-plant --kind rotating", "Scaffold a lean rotating machine"],
      ["miravo models add pump --from centrifugal-pump", "Fork a built-in model"],
      ["miravo models add pump --from acme-corp/cnc-line/cnc-spindle", "Fork a namespace model"],
    ])
    .notes(
      "--kind includes five signals, healthy-to-critical wear, a stop precursor, and Maintain.\nSet assignment starting_hours: 0 to start healthy. Rename and tune for your machine.",
    )
    .action(async (model: string, options: AddOptions) => {
      await addAction(model, options);
    });
}

async function addAction(model: string, options: AddOptions): Promise<void> {
  try {
    const modelName = makeIdentifier(model, "model name");
    if (options.kind !== undefined && options.from !== undefined) {
      throw new MiravoError(
        "Cannot combine --kind with --from.",
        "Choose --kind for a lean scaffold or --from to copy an existing model.",
      );
    }
    const scaffold =
      options.kind === undefined ? undefined : makeKindModel(modelName, options.kind);
    const target = await resolveTargetTemplateBundle(options.in);
    if (target.source === TemplateBundleSource.Builtin) {
      throw new MiravoError(
        `Cannot add model "${modelName}" to built-in template bundle "${target.id}".`,
        "Run miravo init <name> --from <builtin-id>, then add the model to the new template bundle.",
      );
    }

    await mkdir(target.bundleRoot, { recursive: true });
    const targetPath = join(target.bundleRoot, `${modelName}${ASSET_MODEL_FILE_EXTENSION}`);
    if (await Bun.file(targetPath).exists()) {
      throw new MiravoError(
        `Model "${modelName}" already exists in template bundle "${target.id}".`,
        `Edit "${targetPath}" or choose a different model name.`,
      );
    }

    let targetCreated = false;
    let registration: RegistrationOutcome;
    try {
      if (options.from) {
        await copySourceModel(options.from, targetPath, modelName);
      } else {
        await Bun.write(
          targetPath,
          withAttribution(stringify(scaffold ?? makeBlankModel(modelName))),
        );
      }
      targetCreated = true;
      registration = await registerAssetAssignmentInEntry(target.entryPath, modelName);
    } catch (error) {
      if (targetCreated) {
        await rm(targetPath, { force: true });
      }
      throw error;
    }

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ model: modelName, path: targetPath, entryPath: target.entryPath, registration }, null, 2)}\n`,
      );
      return;
    }

    writeOutput();
    writeOutput(`  ${colors.bold("Added model:")} ${modelName}`);
    writeOutput(`    ${displayPath(targetPath) || basename(targetPath)}`);
    if (registration === "added") {
      writeOutput(
        `  ${colors.dim(`Registered in:`)} ${displayPath(target.entryPath) || basename(target.entryPath)}`,
      );
    } else if (registration === "already-referenced") {
      writeOutput(
        `  ${colors.dim(`Already referenced in entry — sibling now overrides built-in.`)}`,
      );
    } else if (registration === "no-assets-block") {
      writeOutput(
        `  ${colors.yellow("warning:")} the entry has no areas, lines, or assets. Edit ${displayPath(target.entryPath) || basename(target.entryPath)} to use the new model.`,
      );
    }
    writeOutput();
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

function withAttribution(yaml: string): string {
  return yaml.includes(MIRAVO_ATTRIBUTION) ? yaml : `# ${MIRAVO_ATTRIBUTION}\n${yaml}`;
}

async function resolveTargetTemplateBundle(
  id: string | undefined,
): Promise<ResolvedTemplateBundle> {
  const catalog = createCatalog();
  return catalog.resolveTemplateBundle(id ?? process.cwd());
}

async function copySourceModel(
  src: string,
  targetPath: string,
  targetModelName: string,
): Promise<void> {
  const sourcePath = await resolveAddSource(src);
  const raw = await Bun.file(sourcePath).text();
  const model = await loadAssetModel(sourcePath);
  const sourceName = model.model.name;

  if (sourceName === targetModelName) {
    await Bun.write(targetPath, withAttribution(raw));
    return;
  }

  const parsed = AssetModelSchema.parse(parse(raw));
  const renamed: AssetModel = { ...parsed, model: { ...parsed.model, name: targetModelName } };
  await Bun.write(targetPath, withAttribution(stringify(renamed)));
}

async function resolveAddSource(src: string): Promise<string> {
  if (isAbsolute(src)) {
    if (!src.endsWith(ASSET_MODEL_FILE_EXTENSION)) {
      throw new MiravoError(
        `Invalid model source "${src}".`,
        `Use an absolute path ending in ${ASSET_MODEL_FILE_EXTENSION}.`,
      );
    }
    if (!(await Bun.file(src).exists())) {
      throw new MiravoError(`Model source not found: "${src}".`, "Check the file path.");
    }
    await loadAssetModel(src);
    return src;
  }

  const catalog = createCatalog();
  if (!src.includes("/")) {
    const modelName = makeIdentifier(src, "source model name");
    return catalog.resolveBuiltinModel(modelName);
  }

  const lastSlash = src.lastIndexOf("/");
  if (lastSlash <= 0 || lastSlash === src.length - 1 || !src.slice(0, lastSlash).includes("/")) {
    throw new MiravoError(
      `Invalid model source "${src}".`,
      "Use <builtin-model-id>, <namespace>/<env-id>/<model>, or an absolute .asset.yaml path.",
    );
  }

  const envRef = src.slice(0, lastSlash);
  const modelName = makeIdentifier(src.slice(lastSlash + 1), "source model name");
  const candidate = (await catalog.resolveModelInBundle(envRef, modelName)).path;

  const model = await loadAssetModel(candidate);
  if (model.model.name !== modelName) {
    throw new MiravoError(
      `Asset filename "${basename(candidate)}" does not match model.name "${model.model.name}".`,
      `Rename the file to "${model.model.name}${ASSET_MODEL_FILE_EXTENSION}" or update model.name to "${modelName}".`,
    );
  }
  return candidate;
}

type RegistrationOutcome = "added" | "already-referenced" | "no-assets-block";

async function registerAssetAssignmentInEntry(
  entryPath: string,
  modelName: string,
): Promise<RegistrationOutcome> {
  if (!(await Bun.file(entryPath).exists())) return "no-assets-block";

  const raw = await Bun.file(entryPath).text();
  const doc = parseDocument(raw);
  if (doc.errors.length > 0) {
    throw new MiravoError(
      `Entry "${entryPath}" is not valid YAML: ${doc.errors[0]?.message ?? "parse error"}.`,
      "Fix the entry file (or run 'miravo validate <env>') before adding assets.",
    );
  }

  if (entryReferencesModel(doc, modelName)) return "already-referenced";

  const assignments = findFirstAssetsSeq(doc);
  if (!assignments) return "no-assets-block";

  assignments.add(doc.createNode({ model: modelName, count: 1, variation: 0 }));
  await Bun.write(entryPath, doc.toString());
  return "added";
}

function entryReferencesModel(doc: Document, modelName: string): boolean {
  const areas = doc.get("areas");
  if (!isSeq(areas)) return false;
  for (const area of areas.items) {
    if (!isMap(area)) continue;
    const lines = area.get("lines");
    if (!isSeq(lines)) continue;
    for (const line of lines.items) {
      if (!isMap(line)) continue;
      const assignments = line.get("assets");
      if (!isSeq(assignments)) continue;
      for (const assignment of assignments.items) {
        if (!isMap(assignment)) continue;
        if (assignment.get("model") === modelName) return true;
      }
    }
  }
  return false;
}

function findFirstAssetsSeq(doc: Document): YAMLSeq | null {
  const areas = doc.get("areas");
  if (!isSeq(areas)) return null;
  const firstArea = areas.items[0];
  if (!isMap(firstArea)) return null;
  const lines = firstArea.get("lines");
  if (!isSeq(lines)) return null;
  const firstLine = lines.items[0];
  if (!isMap(firstLine)) return null;
  const assignments = firstLine.get("assets");
  return isSeq(assignments) ? assignments : null;
}

function makeBlankModel(modelName: string): AssetModel {
  return {
    schema_version: "2",
    model: {
      name: modelName,
      description: "Scaffolded asset model.",
    },
    members: {
      status: {
        kind: "property",
        data_type: "String",
        access: "read",
        default: "idle",
      },
    },
  };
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
