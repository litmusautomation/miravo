import { randomUUID } from "node:crypto";
import { link, mkdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { ContentCatalog, Engine } from "@miravo/core";
import { createEngine, loadTemplate, validateFullTemplate } from "@miravo/core";
import type { AssetModel, MiravoTemplate } from "@miravo/shared";
import {
  ConfigValidationError,
  DEFAULT_TICK_INTERVAL_MS,
  DEFAULT_TIME_MULTIPLIER,
  FactoryNameSchema,
  MAX_CONFIGURABLE_ASSET_COUNT,
  MiravoError,
  resolveTemplateLimits,
} from "@miravo/shared";
import { collectReferencedModels } from "../../lib/template-utils.ts";
import { configLog } from "../../logger.ts";
import { startupAdapterConfig } from "./auto-ports.ts";
import {
  getCommandOptionSource,
  reconcileProtocolBootPlans,
  resolveProtocolBootPlans,
} from "./protocol-plans.ts";
import {
  registerCatalogModelFromCatalog,
  registerModelFromSearchPaths,
} from "./template-loader.ts";
import type { StartOptions } from "./types.ts";

const DEFAULT_FACTORY_NAME_FILE = "factory-name";

// ---------------------------------------------------------------------------
// Step 2: Load and validate
// ---------------------------------------------------------------------------

export async function loadAndValidateTemplate(
  templatePath: string,
  options: StartOptions,
  catalog: ContentCatalog,
): Promise<{
  template: MiravoTemplate;
  models: Map<string, AssetModel>;
  seed: number;
  seedExplicit: boolean;
  builtinModelRoots: readonly string[];
}> {
  const template = await loadTemplate(templatePath);
  const builtinModelRoots = await loadBuiltinModelRoots(catalog);
  const searchPaths = getTemplateModelSearchPaths(templatePath, builtinModelRoots);

  const validation = await validateFullTemplate(templatePath, searchPaths);
  for (const issue of validation.issues) {
    const where = issue.file
      ? `${basename(issue.file)}${issue.line === undefined ? "" : `:${issue.line}`} `
      : "";
    if (issue.severity === "error") {
      configLog.error(`${where}${issue.message}\n  Fix: ${issue.fix}`);
    } else {
      configLog.warn(`${where}${issue.message}`);
    }
  }
  if (!validation.valid) {
    throw new ConfigValidationError({
      message: "Template validation failed. See errors above.",
      fix: "Fix the reported issues and try again.",
      filePath: templatePath,
    });
  }

  const models = new Map<string, AssetModel>();
  for (const modelName of collectReferencedModels(template)) {
    const parsed = validation.models.get(modelName);
    if (parsed) models.set(modelName, parsed);
  }

  const configSeed = template.settings?.seed;
  const cliSeed = options.seed;
  const seedExplicit = cliSeed !== undefined || configSeed !== undefined;
  const seed = cliSeed ?? configSeed ?? Date.now();

  return { template, models, seed, seedExplicit, builtinModelRoots };
}

/**
 * The factory name: `--name`, then `MIRAVO_NAME`, then the home's default factory. The default is
 * generated once and kept in `$MIRAVO_HOME/factory-name`, so every start without a name resumes the
 * same factory and its saved state, whatever templates it boots with.
 */
export async function resolveFactoryName(input: {
  readonly home: string;
  readonly cliName?: string;
  readonly envName?: string;
  readonly persist: boolean;
}): Promise<string> {
  const { home, cliName, envName, persist } = input;
  const rawName =
    normalizeFactoryNameCandidate(cliName) ??
    normalizeFactoryNameCandidate(envName) ??
    (await defaultFactoryName(home, persist));

  const parsed = FactoryNameSchema.safeParse(rawName);
  if (!parsed.success) {
    throw new ConfigValidationError({
      message: `Invalid factory name "${rawName}".`,
      fix: "Use lowercase letters, numbers, and hyphens only (for example: north-plant).",
    });
  }

  return parsed.data;
}

async function defaultFactoryName(home: string, persist: boolean): Promise<string> {
  const path = join(home, DEFAULT_FACTORY_NAME_FILE);
  const file = Bun.file(path);
  if (await file.exists()) {
    const saved = (await file.text()).trim();
    if (FactoryNameSchema.safeParse(saved).success) return saved;
    throw new ConfigValidationError({
      message: `Invalid default factory name "${saved}" in ${path}.`,
      fix: `Delete ${path} to generate a new one, or start with --name <name>.`,
    });
  }
  const generated = `miravo-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  if (!persist) return generated;
  const draft = `${path}.${process.pid}.tmp`;
  try {
    await mkdir(home, { recursive: true });
    await writeFile(draft, `${generated}\n`);
    await link(draft, path);
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return defaultFactoryName(home, false);
    throw new ConfigValidationError({
      message: `Cannot save the default factory name to ${path}: ${(error as Error).message}.`,
      fix: `Make ${home} writable (or set MIRAVO_HOME to a writable directory), or start with --name <name>.`,
    });
  } finally {
    await rm(draft, { force: true });
  }
}

function normalizeFactoryNameCandidate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.trim().length === 0) return undefined;
  return value;
}

// ---------------------------------------------------------------------------
// Step 4: Engine creation
// ---------------------------------------------------------------------------

export function createFactoryEngine(
  template: MiravoTemplate,
  seed: number,
  options: StartOptions,
  templatePath: string,
  factoryName: string,
  builtinModelRoots: readonly string[],
  catalog: ContentCatalog,
): Engine {
  return createBootEngine({
    template,
    seed,
    options,
    templatePath,
    factoryName,
    builtinModelRoots,
    catalog,
  });
}

export function createEmptyEngine(
  seed: number,
  options: StartOptions,
  factoryName: string,
  builtinModelRoots: readonly string[],
  catalog: ContentCatalog,
): Engine {
  return createBootEngine({
    seed,
    options,
    factoryName: factoryName,
    builtinModelRoots,
    catalog,
    skipPersistenceLoad: true,
    skipPersistenceSave: true,
  });
}

export async function loadBuiltinModelRoots(catalog: ContentCatalog): Promise<readonly string[]> {
  return catalog.listBuiltinModelRoots();
}

function createBootEngine(input: {
  readonly template?: MiravoTemplate | undefined;
  readonly seed: number;
  readonly options: StartOptions;
  readonly templatePath?: string | undefined;
  readonly factoryName: string;
  readonly builtinModelRoots: readonly string[];
  readonly catalog: ContentCatalog;
  readonly skipPersistenceLoad?: boolean;
  readonly skipPersistenceSave?: boolean;
}): Engine {
  const {
    template,
    seed,
    options,
    templatePath,
    factoryName,
    builtinModelRoots,
    catalog,
    skipPersistenceLoad,
    skipPersistenceSave,
  } = input;
  const tickIntervalMs =
    options.tick ?? template?.settings?.tick_interval_ms ?? DEFAULT_TICK_INTERVAL_MS;
  const timeMultiplier =
    options.speed ?? template?.settings?.time_multiplier ?? DEFAULT_TIME_MULTIPLIER;
  const overrunThresholdMultiplier = template?.settings?.overrun_threshold_multiplier;
  const limits = template ? resolveTemplateLimits(template) : undefined;
  const searchPaths =
    templatePath !== undefined
      ? getTemplateModelSearchPaths(templatePath, builtinModelRoots)
      : undefined;

  let engine!: Engine;
  engine = createEngine({
    factoryName: factoryName,
    seed,
    tickIntervalMs,
    timeMultiplier,
    ...(options.runFor !== undefined ? { pauseAtSimulationSeconds: options.runFor } : {}),
    maxStepS: template?.settings?.max_step_s,
    maxSubsteps: template?.settings?.max_substeps,
    maxAssetCount: MAX_CONFIGURABLE_ASSET_COUNT,
    overrunThresholdMultiplier,
    ...(template !== undefined && templatePath !== undefined
      ? {
          templateMetadata: {
            name: template.name,
            path: templatePath,
          },
        }
      : {}),
    adapterRestoreConfig: (name, config) => startupAdapterConfig(options, name, config),
    beforeRun: async ({
      restoredFromPersistence,
      persistedDisabledAdapters,
      failedAdapterRestores,
    }) => {
      const protocolBootPlans = resolveProtocolBootPlans({
        options,
        optionSources: {
          s7: getCommandOptionSource(options.command, "s7"),
          s7Port: getCommandOptionSource(options.command, "s7Port"),
          s7Host: getCommandOptionSource(options.command, "s7Host"),
          sparkplug: getCommandOptionSource(options.command, "sparkplug"),
          sparkplugPort: getCommandOptionSource(options.command, "sparkplugPort"),
          sparkplugHost: getCommandOptionSource(options.command, "sparkplugHost"),
          sparkplugUrl: getCommandOptionSource(options.command, "sparkplugUrl"),
          sparkplugUsername: getCommandOptionSource(options.command, "sparkplugUsername"),
          sparkplugGroup: getCommandOptionSource(options.command, "sparkplugGroup"),
          sparkplugNode: getCommandOptionSource(options.command, "sparkplugNode"),
          sparkplugPrimaryHost: getCommandOptionSource(options.command, "sparkplugPrimaryHost"),
          mqtt: getCommandOptionSource(options.command, "mqtt"),
          opcua: getCommandOptionSource(options.command, "opcua"),
          mqttPort: getCommandOptionSource(options.command, "mqttPort"),
          mqttHost: getCommandOptionSource(options.command, "mqttHost"),
          mqttMode: getCommandOptionSource(options.command, "mqttMode"),
          mqttUrl: getCommandOptionSource(options.command, "mqttUrl"),
          mqttUsername: getCommandOptionSource(options.command, "mqttUsername"),
          opcuaPort: getCommandOptionSource(options.command, "opcuaPort"),
          opcuaHost: getCommandOptionSource(options.command, "opcuaHost"),
          modbus: getCommandOptionSource(options.command, "modbus"),
          modbusPort: getCommandOptionSource(options.command, "modbusPort"),
          modbusHost: getCommandOptionSource(options.command, "modbusHost"),
        },
        restoredFromPersistence,
        persistedDisabledAdapters,
        failedAdapterRestores,
        templateProtocols: template?.protocols,
      });

      await reconcileProtocolBootPlans(engine, protocolBootPlans);
      const failed = [...failedAdapterRestores].filter(
        (name) =>
          !engine
            .getAvailableAdapters()
            .some((adapter) => adapter.name === name && adapter.enabled) &&
          !protocolBootPlans.some(
            (plan) => plan.name === name && plan.overrideRestore && !plan.shouldEnable,
          ),
      );
      if (failed.length > 0) {
        throw new MiravoError(
          `Startup could not restore requested adapters: ${failed.join(", ")}.`,
          "Check the preceding restore diagnostics. Supply missing credentials or explicitly disable the adapter and retry.",
        );
      }
    },
    persistence: {
      enabled: true,
      resetOnStart: options.fresh ?? false,
      skipLoad: skipPersistenceLoad ?? false,
      skipSave: skipPersistenceSave ?? false,
      ensureModelRegistered: async (modelName) => {
        try {
          await registerCatalogModelFromCatalog(catalog, engine.runtime, modelName);
          return;
        } catch {
          if (!searchPaths || !limits) {
            throw new MiravoError(
              `Model "${modelName}" is unavailable during restore.`,
              "Start with --template <id|path> or load a template that defines the missing model.",
            );
          }
          registerModelFromSearchPaths(
            engine.runtime,
            modelName,
            searchPaths,
            limits.maxMembersPerModel,
          );
        }
      },
    },
  });

  return engine;
}

/**
 * Load the boot template and every extra `-t` template. Boot goes through the same loader and
 * identity rule as a runtime `load`, so ids match what the LE planner computes.
 */
export async function loadStartTemplates(
  engine: Engine,
  templatePaths: readonly string[],
): Promise<void> {
  for (const templatePath of templatePaths) {
    const result = await engine.execute({ type: "loadTemplate", templatePath });
    if (!result.success) {
      throw new MiravoError(
        result.message,
        result.error ?? "Check that the template is valid and compatible.",
      );
    }
  }
}

function getTemplateModelSearchPaths(
  templatePath: string,
  builtinModelRoots: readonly string[],
): readonly string[] {
  return [dirname(resolve(templatePath)), ...builtinModelRoots];
}
