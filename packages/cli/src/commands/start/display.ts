import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { Engine } from "@miravo/core";
import type { AssetModel, MiravoTemplate, ProtocolName } from "@miravo/shared";
import { MIRAVO_VERSION } from "@miravo/shared";
import { box, colors } from "consola/utils";
import { forEachAssetAssignment } from "../../lib/template-utils.ts";
import { engineLog, isPlain, writeOutput } from "../../logger.ts";
import { formatKeyValue, formatTable, sep } from "../../output.ts";
import {
  computeProtocolCoverage,
  coverageNote,
  type ProtocolCoverage,
} from "./protocol-coverage.ts";

/** Where the admin console is served, or why it is not. `url` is null when it is not served. */
export interface ConsoleStatus {
  readonly url: string | null;
  readonly warning: string | null;
}

const CONSOLE_MISSING_WARNING =
  "Console unavailable: console-dist/ not found next to the miravo binary. Reinstall Miravo with the steps for your platform at https://miravo.litmus.dev/docs#install-miravo-yourself, or pass --no-ui.";

/** `--no-ui` is silent; an enabled UI without a console build warns with the fix. */
export function resolveConsoleStatus(
  uiEnabled: boolean,
  consoleDir: string | undefined,
  adminUrl: string,
): ConsoleStatus {
  if (!uiEnabled) return { url: null, warning: null };
  if (consoleDir !== undefined && existsSync(join(consoleDir, "index.html"))) {
    return { url: `${adminUrl}/`, warning: null };
  }
  return { url: null, warning: CONSOLE_MISSING_WARNING };
}

// ---------------------------------------------------------------------------
// Step 6: Startup banner
// ---------------------------------------------------------------------------

export function printStartupBanner(
  templatePath: string,
  engine: Engine,
  seed: number,
  seedExplicit: boolean,
  mqttEndpoint: string | null,
  opcuaEndpoint: string | null,
  modbusEndpoint: string | null,
  factoryName: string,
  adminEndpoint: string,
  coverage: ProtocolCoverage = {},
  consoleStatus: ConsoleStatus = { url: null, warning: null },
): void {
  const state = engine.getState();
  const templateLabel = templatePath.trim().length > 0 ? basename(templatePath) : "None";
  const identity =
    `    ${colors.bold(factoryName)}` +
    `${sep}${colors.bold(String(state.assets.length))} assets` +
    `${sep}${colors.bold(String(state.models.length))} models`;

  const endpointEntries: Array<readonly [string, string]> = [
    [colors.dim("Admin"), colors.cyan(adminEndpoint)],
  ];
  if (consoleStatus.url)
    endpointEntries.push([colors.dim("Console"), colors.cyan(consoleStatus.url)]);
  const withNote = (endpoint: string, protocol: keyof ProtocolCoverage): string => {
    const note = coverageNote(coverage[protocol]);
    return note ? `${colors.cyan(endpoint)}  ${colors.dim(note)}` : colors.cyan(endpoint);
  };
  if (mqttEndpoint) endpointEntries.push([colors.dim("MQTT"), withNote(mqttEndpoint, "mqtt")]);
  if (opcuaEndpoint) endpointEntries.push([colors.dim("OPC UA"), withNote(opcuaEndpoint, "opcua")]);
  if (modbusEndpoint) {
    endpointEntries.push([colors.dim("Modbus"), withNote(modbusEndpoint, "modbus")]);
  }

  const s7 = state.availableAdapters?.find((adapter) => adapter.name === "s7" && adapter.enabled);
  if (s7?.endpoint) endpointEntries.push([colors.dim("S7"), withNote(s7.endpoint, "s7")]);
  const sparkplug = state.availableAdapters?.find(
    (adapter) => adapter.name === "sparkplug" && adapter.enabled,
  );
  if (sparkplug?.endpoint)
    endpointEntries.push([colors.dim("Sparkplug"), colors.cyan(sparkplug.endpoint)]);

  const seedStr = seedExplicit ? `seed ${seed}` : `seed ${seed} (random)`;
  const configFooter = colors.dim(
    `    ${templateLabel} · ${state.config.tickIntervalMs}ms · ${state.config.timeMultiplier}x · ${seedStr}`,
  );

  const content = [
    identity,
    "",
    formatKeyValue(endpointEntries),
    ...(consoleStatus.warning ? ["", `    ${colors.yellow(consoleStatus.warning)}`] : []),
    "",
    configFooter,
  ].join("\n");
  const header = `${colors.cyan(colors.bold("Miravo"))} ${colors.dim(`v${MIRAVO_VERSION}`)}`;

  if (isPlain()) {
    writeOutput(header);
    writeOutput(content);
    writeOutput();
    engineLog.start("Press Ctrl+C to stop.");
    return;
  }

  writeOutput(
    box(content, {
      title: header,
      style: { borderColor: "cyan", borderStyle: "rounded" },
    }),
  );
  engineLog.start("Press Ctrl+C to stop.");
}

const PROTOCOL_LABELS: Record<ProtocolName, string> = {
  mqtt: "MQTT",
  sparkplug: "Sparkplug B",
  opcua: "OPC UA",
  modbus: "Modbus",
  s7: "S7",
};

function countTemplateAssets(
  template: MiravoTemplate,
  models: Map<string, AssetModel>,
): { readonly totalAssets: number; readonly totalMembers: number } {
  let totalAssets = 0;
  let totalMembers = 0;
  forEachAssetAssignment(template, (_area, _line, assignment) => {
    totalAssets += assignment.count;
    const model = models.get(assignment.model);
    if (model) {
      totalMembers += assignment.count * Object.keys(model.members).length;
    }
  });
  return { totalAssets, totalMembers };
}

/** Machine-readable `start --dry-run --json` summary. */
export function printDryRunJson(
  factoryName: string,
  seed: number,
  seedExplicit: boolean,
  enabledProtocols: readonly ProtocolName[],
  consoleUrl: string | null,
  source:
    | {
        readonly template: MiravoTemplate;
        readonly models: Map<string, AssetModel>;
        readonly templatePath: string;
      }
    | undefined,
): void {
  const summary = source
    ? {
        template: source.templatePath,
        models: [...source.models.keys()],
        ...countTemplateAssets(source.template, source.models),
        protocolCoverage: computeProtocolCoverage(source.template, enabledProtocols),
      }
    : { template: null, models: [], totalAssets: 0, totalMembers: 0, protocolCoverage: {} };
  process.stdout.write(
    `${JSON.stringify(
      { valid: true, factory: factoryName, seed, seedExplicit, consoleUrl, ...summary },
      null,
      2,
    )}\n`,
  );
}

export function printDryRunSummary(
  template: MiravoTemplate,
  models: Map<string, AssetModel>,
  seed: number,
  seedExplicit: boolean,
  templatePath: string,
  enabledProtocols: readonly ProtocolName[],
): void {
  writeOutput("Dry-run validation passed.");

  const seedValue = seedExplicit
    ? colors.bold(String(seed))
    : `${colors.bold(String(seed))} ${colors.gray("(random — add seed to config to reproduce)")}`;

  const lines: string[] = [];

  lines.push(
    formatKeyValue([
      [colors.dim("Template"), templatePath],
      [colors.dim("Seed"), seedValue],
    ]),
  );

  const modelRows = [...models.values()].map((m) => ({
    name: colors.cyan(m.model.name),
    members: String(Object.keys(m.members).length),
    faults: String(m.faults?.length ?? 0),
    lifecycle: m.lifecycle ? `${m.lifecycle.stages.length} stages` : colors.dim("none"),
  }));

  if (modelRows.length > 0) {
    lines.push("");
    lines.push(`  ${colors.bold("Models:")}`);
    lines.push(
      formatTable(
        {
          name: colors.dim("Name"),
          members: colors.dim("Members"),
          faults: colors.dim("Faults"),
          lifecycle: colors.dim("Lifecycle"),
        },
        modelRows,
      ),
    );
  }

  const { totalAssets, totalMembers } = countTemplateAssets(template, models);

  lines.push("");
  lines.push(
    formatKeyValue([
      [colors.dim("Total assets"), colors.bold(String(totalAssets))],
      [colors.dim("Total members"), colors.bold(String(totalMembers))],
    ]),
  );

  const coverage = computeProtocolCoverage(template, enabledProtocols);
  const partial = enabledProtocols.flatMap((protocol) => {
    const note = coverageNote(coverage[protocol]);
    return note ? [[colors.dim(PROTOCOL_LABELS[protocol]), note] as const] : [];
  });
  if (partial.length > 0) lines.push(formatKeyValue(partial));

  if (isPlain()) {
    writeOutput("Summary");
    for (const line of lines) {
      writeOutput(line);
    }
    writeOutput();
    return;
  }

  writeOutput(
    box(lines.join("\n"), {
      title: " Summary ",
      style: { borderColor: "cyan", borderStyle: "rounded" },
    }),
  );
}

export function printEmptyDryRunSummary(
  factoryName: string,
  seed: number,
  seedExplicit: boolean,
): void {
  writeOutput("Dry-run validation passed.");

  const seedValue = seedExplicit
    ? colors.bold(String(seed))
    : `${colors.bold(String(seed))} ${colors.gray("(random — pass --seed to reproduce)")}`;

  const lines: string[] = [
    formatKeyValue([
      [colors.dim("Template"), "None"],
      [colors.dim("Factory"), factoryName],
      [colors.dim("Seed"), seedValue],
    ]),
    "",
    formatKeyValue([
      [colors.dim("Total assets"), colors.bold("0")],
      [colors.dim("Total members"), colors.bold("0")],
    ]),
  ];

  if (isPlain()) {
    writeOutput("Summary");
    for (const line of lines) {
      writeOutput(line);
    }
    writeOutput();
    return;
  }

  writeOutput(
    box(lines.join("\n"), {
      title: " Summary ",
      style: { borderColor: "cyan", borderStyle: "rounded" },
    }),
  );
}
