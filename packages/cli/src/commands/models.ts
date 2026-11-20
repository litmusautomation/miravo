import { resolve } from "node:path";
import { loadAssetModel } from "@miravo/core";
import type { AssetModel, GeneratorConfig, ModelSummary } from "@miravo/shared";
import { ASSET_MODEL_FILE_EXTENSION, MiravoError } from "@miravo/shared";
import { Option } from "commander";
import { colors } from "consola/utils";
import { listCatalogModels, resolveCatalogModel } from "../lib/catalog-models.ts";
import { handleCommandError } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { displayPath } from "../lib/display-path.ts";
import { createCatalog } from "../lib/template-locator.ts";
import { writeOutput } from "../logger.ts";
import { formatTable } from "../output.ts";
import { registerModelsAddCommand } from "./models-add.ts";

const MODEL_SOURCES = ["builtin", "personal", "namespace", "cwd"] as const;

interface ModelsListOptions {
  readonly source?: (typeof MODEL_SOURCES)[number];
  readonly json?: boolean;
}

// ---------------------------------------------------------------------------
// Command registration
// ---------------------------------------------------------------------------

export function registerModelsCommand(program: MiravoCommand): void {
  const models = program
    .command("models")
    .description("Manage asset models")
    .examples([
      ["miravo models list", "List all models"],
      ["miravo models inspect centrifugal-pump", "Show a model"],
      ["miravo models add pump --from centrifugal-pump", "Fork a model into this bundle"],
    ]);

  models
    .command("list")
    .description("List available asset models")
    .addOption(
      new Option("--source <source>", "Only models from this source").choices(MODEL_SOURCES),
    )
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo models list", "List all models"],
      ["miravo models list --source builtin --json", "List built-in models as JSON"],
    ])
    .action(async (options: ModelsListOptions) => {
      await modelsListAction(options);
    });

  registerModelsAddCommand(models);

  models
    .command("inspect <name>")
    .description("Show an asset model")
    .option("--raw", "Print the raw YAML")
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo models inspect centrifugal-pump", "Show a model"],
      ["miravo models inspect centrifugal-pump --json", "Print JSON"],
      ["miravo models inspect centrifugal-pump --raw", "Print the raw YAML"],
    ])
    .action(async (name: string, options: { readonly raw?: boolean; readonly json?: boolean }) => {
      await modelsInspectAction(name, options);
    });
}

async function modelsListAction(options: ModelsListOptions): Promise<void> {
  try {
    const catalog = createCatalog();
    const allModels = await listCatalogModels(catalog, options.source);

    const builtinModels: ModelSummary[] = [];
    const personalModels: ModelSummary[] = [];
    const namespaceModels: ModelSummary[] = [];
    const cwdModels: ModelSummary[] = [];

    for (const model of allModels) {
      if (model.source === "builtin") {
        builtinModels.push(model);
      } else if (model.source === "cwd") {
        cwdModels.push(model);
      } else if (model.source === "namespace") {
        namespaceModels.push(model);
      } else {
        personalModels.push(model);
      }
    }

    if (
      builtinModels.length === 0 &&
      cwdModels.length === 0 &&
      personalModels.length === 0 &&
      namespaceModels.length === 0
    ) {
      if (options.json) {
        process.stdout.write("[]\n");
        return;
      }
      writeOutput("No models found.");
      return;
    }

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify([...builtinModels, ...personalModels, ...namespaceModels, ...cwdModels], null, 2)}\n`,
      );
      return;
    }

    const headers = {
      name: colors.dim("Name"),
      members: colors.dim("Members"),
      methods: colors.dim("Methods"),
      faults: colors.dim("Faults"),
      lifecycle: colors.dim("Lifecycle"),
      source: colors.dim("Source"),
    };

    const renderSection = (label: string, models: readonly ModelSummary[]): void => {
      if (models.length === 0) return;
      writeOutput();
      writeOutput(`  ${colors.bold(`${label}:`)}`);
      writeOutput(
        formatTable(
          headers,
          models.map((m) => ({
            name: colors.cyan(m.name),
            members: String(m.memberCount),
            methods: String(m.methodCount),
            faults: String(m.faultCount),
            lifecycle:
              m.lifecycleStageCount > 0 ? `${m.lifecycleStageCount} stages` : colors.dim("none"),
            source: colors.dim(m.source),
          })),
        ),
      );
    };

    renderSection("Built-in", builtinModels);
    renderSection("Personal", personalModels);
    renderSection("Namespace", namespaceModels);
    renderSection("Project", cwdModels);
    writeOutput();
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

async function modelsInspectAction(
  name: string,
  options: { readonly raw?: boolean; readonly json?: boolean },
): Promise<void> {
  try {
    if (options.raw && options.json) {
      throw new MiravoError(
        "Cannot combine --raw with --json for model inspection.",
        "Choose either --raw to print YAML or --json to print structured metadata.",
      );
    }

    const catalog = createCatalog();
    const isPath = name.includes("/") || name.endsWith(ASSET_MODEL_FILE_EXTENSION);
    const resolved = isPath
      ? { path: resolve(name), source: "file" as const }
      : await resolveCatalogModel(catalog, name);
    const resolvedPath = resolved.path;
    const sourceLabel = resolved.source;

    if (options.raw) {
      const rawText = await Bun.file(resolvedPath).text();
      process.stdout.write(rawText);
      return;
    }

    const model = await loadAssetModel(resolvedPath);
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ sourcePath: resolvedPath, sourceLabel, model }, null, 2)}\n`,
      );
      return;
    }
    const output = formatModelInspect(model, resolvedPath, sourceLabel);
    writeOutput(output);
  } catch (error) {
    handleCommandError(error, options.json);
  }
}

// ---------------------------------------------------------------------------
// Formatting helpers (exported for testing)
// ---------------------------------------------------------------------------

export function formatGeneratorSummary(generator: GeneratorConfig): string {
  switch (generator.type) {
    case "sine":
      return `sine (center: ${generator.center})`;
    case "noise":
      return `noise (center: ${generator.center})`;
    case "correlated":
      return `correlated (source: ${generator.source})`;
    case "random-walk":
      return `random-walk (${generator.min}..${generator.max})`;
    case "step":
      return `step (${generator.values.length} values)`;
    case "state-machine":
      return `state-machine (${generator.states.length} states)`;
    case "health-dependent":
      return `health-dependent (${Object.keys(generator.stages).length} stages)`;
    case "ramp":
      return `ramp (rate: ${generator.rate}, duration: ${generator.duration}s)`;
    case "mean-reverting-noise":
      return `mean-reverting-noise (mean: ${generator.mean}, tau: ${generator.tau}s)`;
    case "timetable":
      return `timetable (${generator.points.length} points)`;
    case "first-order-lag":
      return `first-order-lag (tau: ${generator.tau}s)`;
    case "integrator":
      return `integrator (gain: ${generator.gain})`;
    case "transport-delay":
      return `transport-delay (delay: ${generator.delay}s)`;
    case "slew-rate-limiter":
      return `slew-rate-limiter (rate_up: ${generator.rate_up})`;
    case "second-order":
      return `second-order (freq: ${generator.natural_freq_hz}Hz, zeta: ${generator.damping_ratio})`;
    case "hysteresis-relay":
      return `hysteresis-relay (on: ${generator.on_threshold}, off: ${generator.off_threshold})`;
    case "weighted-sum":
      return `weighted-sum (${generator.terms.length} terms)`;
    case "expression":
      return `expression (${generator.expression})`;
    case "gate":
      return `gate (enabled: ${generator.enabled_member})`;
    case "waveform":
      return `waveform (shape: ${generator.shape}, period: ${generator.period}s)`;
    case "chirp":
      return `chirp (${generator.start_freq_hz}–${generator.end_freq_hz}Hz, ${generator.sweep_duration}s)`;
    case "impulse":
      return `impulse (amplitude: ${generator.amplitude}${generator.rate_per_hour !== undefined ? `, rate=${generator.rate_per_hour}/h` : ``})`;
    default: {
      const _exhaustive: never = generator;
      return String(_exhaustive);
    }
  }
}

export function formatModelInspect(
  model: AssetModel,
  sourcePath: string,
  sourceLabel: string,
): string {
  const lines: string[] = [];

  if (model.model.description) {
    lines.push(
      `  ${colors.cyan(colors.bold(model.model.name))} ${colors.dim("\u2014")} ${model.model.description}`,
    );
  } else {
    lines.push(`  ${colors.cyan(colors.bold(model.model.name))}`);
  }
  lines.push("");

  if (model.parameters && Object.keys(model.parameters).length > 0) {
    lines.push(`  ${colors.bold("Parameters:")}`);
    lines.push(
      formatTable(
        {
          name: colors.dim("Name"),
          type: colors.dim("Type"),
          defaultVal: colors.dim("Default"),
          unit: colors.dim("Unit"),
        },
        Object.entries(model.parameters).map(([name, param]) => ({
          name,
          type: param.type,
          defaultVal: String(param.default),
          unit: param.unit ?? "",
        })),
      ),
    );
    lines.push("");
  }

  if (model.inputs && Object.keys(model.inputs).length > 0) {
    lines.push(`  ${colors.bold("Inputs (bound per template):")}`);
    lines.push(
      formatTable(
        {
          name: colors.dim("Name"),
          defaultVal: colors.dim("Default"),
          unit: colors.dim("Unit"),
          description: colors.dim("Description"),
        },
        Object.entries(model.inputs).map(([name, port]) => ({
          name,
          defaultVal: String(port.default),
          unit: port.unit ?? "",
          description: port.description ?? "",
        })),
      ),
    );
    lines.push("");
  }

  const memberEntries = Object.entries(model.members) as Array<
    [string, AssetModel["members"][string]]
  >;
  lines.push(`  ${colors.bold(`Members (${memberEntries.length}):`)}`);
  lines.push(
    formatTable(
      {
        name: colors.dim("Name"),
        kind: colors.dim("Kind"),
        dataType: colors.dim("Data Type"),
        unit: colors.dim("Unit"),
        generator: colors.dim("Generator"),
      },
      memberEntries.map(([name, member]) => ({
        name,
        kind: member.kind,
        dataType: member.data_type,
        unit: member.unit ?? "",
        generator:
          member.kind === "variable" && member.generator
            ? formatGeneratorSummary(member.generator)
            : colors.dim("none"),
      })),
    ),
  );
  lines.push("");

  const methodEntries = Object.entries(model.methods ?? {});
  if (methodEntries.length > 0) {
    lines.push(`  ${colors.bold(`Methods (${methodEntries.length}):`)}`);
    lines.push(
      formatTable(
        {
          name: colors.dim("Name"),
          inputs: colors.dim("Inputs"),
          outputs: colors.dim("Outputs"),
          description: colors.dim("Description"),
        },
        methodEntries.map(([name, method]) => ({
          name,
          inputs: String(Object.keys(method.input_arguments ?? {}).length),
          outputs: String(Object.keys(method.output_arguments ?? {}).length),
          description: method.description ?? "",
        })),
      ),
    );
    lines.push("");
  } else {
    lines.push(`  ${colors.bold("Methods:")} ${colors.dim("none")}`);
    lines.push("");
  }

  if (model.lifecycle && model.lifecycle.stages.length > 0) {
    const stageNames = model.lifecycle.stages.map((s) => s.name).join(` ${colors.dim("\u2192")} `);
    lines.push(`  ${colors.bold("Lifecycle:")} ${stageNames}`);
  } else {
    lines.push(`  ${colors.bold("Lifecycle:")} ${colors.dim("none")}`);
  }

  if (model.faults && model.faults.length > 0) {
    const faultNames = model.faults.map((f) => f.name).join(", ");
    lines.push(`  ${colors.bold("Faults:")} ${faultNames}`);
  } else {
    lines.push(`  ${colors.bold("Faults:")} ${colors.dim("none")}`);
  }

  const relPath = displayPath(sourcePath);
  lines.push(`  ${colors.bold("Source:")} ${sourceLabel} ${colors.gray(`(${relPath})`)}`);

  return lines.join("\n");
}
