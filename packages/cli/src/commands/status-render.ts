import type {
  AdapterMetrics,
  EngineMetricsSnapshot,
  EngineStateSnapshot,
  LoadedTemplate,
} from "@miravo/shared";
import { colors } from "consola/utils";
import { UsageError } from "../lib/cli-errors.ts";
import { writeOutput } from "../logger.ts";
import {
  formatClientsSummary,
  formatCount,
  formatDuration,
  formatHealthSuffix,
  formatKeyValue,
  formatTable,
} from "../output.ts";

type AssetState = EngineStateSnapshot["assets"][number];

export interface StatusData {
  readonly metrics: EngineMetricsSnapshot;
  readonly state: EngineStateSnapshot;
  readonly templates: readonly LoadedTemplate[];
  readonly viewToken?: string | undefined;
  readonly controlToken?: string | undefined;
}

export interface StatusRenderContext {
  readonly adminUrl: string;
  readonly watch: boolean;
}

function standaloneAssets(data: StatusData): readonly AssetState[] {
  const templated = new Set(data.templates.flatMap((template) => template.assetIds));
  return data.state.assets.filter((asset) => !templated.has(asset.id));
}

function resolveAssetId(data: StatusData, assetId: string): string {
  if (data.state.assets.some((a) => a.id === assetId)) return assetId;
  const matches = data.templates.flatMap((t) =>
    t.assetIds.filter((id) => id === `${t.templateId}-${assetId}`),
  );
  if (matches.length > 1)
    throw new UsageError(
      `Asset "${assetId}" is in more than one loaded template: ${matches.join(", ")}.`,
      `Use the full id, for example "${matches[0]}".`,
    );
  return matches[0] ?? assetId;
}

function templateIdOf(data: StatusData, assetId: string): string | null {
  return data.templates.find((template) => template.assetIds.includes(assetId))?.templateId ?? null;
}

/** `--json` payload for the overview: `templates[]` and `standalone[]` next to metrics and state. */
export function buildOverviewPayload(data: StatusData): unknown {
  return {
    metrics: data.metrics,
    state: data.state,
    templates: data.templates,
    standalone: standaloneAssets(data).map((asset) => ({ id: asset.id, model: asset.model })),
    ...(data.viewToken ? { viewToken: data.viewToken } : {}),
    ...(data.controlToken ? { controlToken: data.controlToken } : {}),
  };
}

/** `--json` payload for `--asset`, or the not-found envelope when the asset does not exist. */
export function buildAssetPayload(
  data: StatusData,
  assetId: string,
): { readonly payload: unknown; readonly found: boolean } {
  const resolvedId = resolveAssetId(data, assetId);
  const asset = data.state.assets.find((a) => a.id === resolvedId);
  if (!asset) {
    return {
      payload: {
        error: `Asset "${assetId}" not found`,
        available: data.state.assets.map((a) => a.id),
      },
      found: false,
    };
  }
  return {
    payload: { metrics: data.metrics.core, asset, templateId: templateIdOf(data, resolvedId) },
    found: true,
  };
}

function areasSummary(template: LoadedTemplate): string {
  return template.areas
    .map((area) => (area.lines.length > 0 ? `${area.name} (${area.lines.join(", ")})` : area.name))
    .join("; ");
}

function assetsTable(assets: readonly AssetState[]): string {
  const hasQuarantined = assets.some((i) => i.isQuarantined);
  const rows = assets.map((inst) => ({
    id: colors.cyan(inst.id),
    model: inst.model,
    stage: inst.lifecycleStage,
    faults:
      inst.activeFaults.length > 0
        ? colors.yellow(inst.activeFaults.join(", "))
        : colors.dim("none"),
    hours: `${inst.operatingHours.toFixed(0)}h`,
    ...(hasQuarantined ? { quarantined: inst.isQuarantined ? colors.red("yes") : "" } : {}),
  }));

  const headers: Record<string, string> = {
    id: colors.dim("ID"),
    model: colors.dim("Model"),
    stage: colors.dim("Stage"),
    faults: colors.dim("Faults"),
    hours: colors.dim("Hours"),
  };
  if (hasQuarantined) {
    headers["quarantined"] = colors.dim("Quarantined");
  }
  return formatTable(headers, rows);
}

export function renderOverview(data: StatusData, context: StatusRenderContext): void {
  const { state, metrics } = data;
  const { core, fleet } = metrics;
  const sparkplugAdapter = metrics.adapters.find((a) => a.name === "sparkplug");
  const mqttAdapter = metrics.adapters.find((a) => a.name === "mqtt");
  const opcuaAdapter = metrics.adapters.find((a) => a.name === "opcua");
  const s7Adapter = metrics.adapters.find((a) => a.name === "s7");
  const modbusAdapter = metrics.adapters.find((a) => a.name === "modbus");

  const sep = colors.dim(" | ");

  writeOutput();
  const heading = state.factoryName ? `Miravo status: ${state.factoryName}` : "Miravo status";
  writeOutput(`  ${colors.bold(colors.cyan(heading))}`);
  const headerRows: [string, string][] = [[colors.dim("Target"), colors.dim(context.adminUrl)]];
  if (context.watch) {
    headerRows.push([colors.dim("Mode"), colors.dim("watch (1s refresh, Ctrl+C to stop)")]);
  }
  writeOutput(formatKeyValue(headerRows));
  writeOutput();

  const stateColor =
    core.state === "running" ? colors.green : core.state === "paused" ? colors.yellow : colors.red;
  const tps =
    core.actualTicksPerSecond > 0 ? `${core.actualTicksPerSecond.toFixed(1)} ticks/s` : "";

  writeOutput(
    formatKeyValue([
      [
        colors.dim("Engine"),
        `${stateColor(core.state)}${sep}tick #${formatCount(core.tickCount)}${sep}uptime: ${formatDuration(core.uptimeMs)}${tps ? sep + tps : ""}`,
      ],
      [
        colors.dim("Fleet"),
        `${colors.bold(String(core.assetCount))} assets${sep}${colors.bold(String(core.memberValueCount))} data points`,
      ],
    ]),
  );

  for (const line of state.lines ?? []) {
    writeOutput(`  Line ${line.line} — station / state / good / scrap`);
    for (const station of line.stations)
      writeOutput(`    ${station.id}  ${station.state}  ${station.good}  ${station.scrap}`);
    writeOutput(
      `    buffers: ${line.buffers.map((b) => `${b.after}=${b.level}/${b.capacity}`).join(", ")}`,
    );
  }

  const lifecycleEntries = Object.entries(fleet.lifecycleBreakdown);
  if (lifecycleEntries.length > 0) {
    const healthStr = lifecycleEntries.map(([stage, count]) => `${count} ${stage}`).join(", ");
    writeOutput(formatKeyValue([[colors.dim("Health"), healthStr]]));
  }

  if (fleet.activeFaultCount > 0) {
    const faultStr = fleet.faultBreakdown.map((f) => `${f.fault} (${f.count})`).join(", ");
    writeOutput(
      formatKeyValue([
        [
          colors.dim("Faults"),
          `${colors.yellow(String(fleet.activeFaultCount))} active: ${faultStr}`,
        ],
      ]),
    );
  } else {
    writeOutput(formatKeyValue([[colors.dim("Faults"), colors.green("none")]]));
  }

  const adapterRows: [string, string][] = [];
  if (sparkplugAdapter) {
    adapterRows.push([
      colors.dim("Sparkplug B"),
      formatAdapterStatusLine("sparkplug", sparkplugAdapter.metrics, "published", sep),
    ]);
  }
  if (mqttAdapter) {
    adapterRows.push([
      colors.dim("MQTT"),
      formatAdapterStatusLine("mqtt", mqttAdapter.metrics, "published", sep),
    ]);
  }
  if (opcuaAdapter) {
    adapterRows.push([
      colors.dim("OPC UA"),
      formatAdapterStatusLine("opcua", opcuaAdapter.metrics, "updates", sep),
    ]);
  }
  if (s7Adapter)
    adapterRows.push([
      colors.dim("S7"),
      formatAdapterStatusLine("s7", s7Adapter.metrics, "updates", sep),
    ]);
  if (modbusAdapter) {
    adapterRows.push([
      colors.dim("Modbus"),
      formatAdapterStatusLine("modbus", modbusAdapter.metrics, "updates", sep),
    ]);
  }
  if (adapterRows.length > 0) {
    writeOutput(formatKeyValue(adapterRows));
  }

  if (
    core.engineErrorsCount > 0 ||
    core.tickOverrunsCount > 0 ||
    core.circuitBreakerTripsCount > 0
  ) {
    writeOutput(
      formatKeyValue([
        [
          colors.dim("Errors"),
          `${core.engineErrorsCount} engine${sep}${core.tickOverrunsCount} overruns${sep}${core.circuitBreakerTripsCount} breaker trips`,
        ],
      ]),
    );
  }

  writeOutput();
  writeOutput(`  ${colors.bold("Templates:")}`);
  if (data.templates.length === 0) {
    writeOutput(`    ${colors.dim("none loaded")}`);
  } else {
    writeOutput(
      formatTable(
        {
          id: colors.dim("ID"),
          name: colors.dim("Name"),
          assets: colors.dim("Assets"),
          areas: colors.dim("Areas (lines)"),
        },
        data.templates.map((template) => ({
          id: colors.cyan(template.templateId),
          name: template.templateName,
          assets: String(template.assetIds.length),
          areas: areasSummary(template),
        })),
      ),
    );
  }

  const standalone = standaloneAssets(data);
  writeOutput();
  writeOutput(`  ${colors.bold("Standalone:")}`);
  if (standalone.length === 0) {
    writeOutput(`    ${colors.dim("none")}`);
  } else {
    writeOutput(assetsTable(standalone));
  }

  writeOutput();
}

function formatAdapterStatusLine(
  adapterName: string,
  metrics: AdapterMetrics,
  throughputVerb: "published" | "updates",
  sep: string,
): string {
  const connStr = metrics.connected ? colors.green("connected") : colors.red("disconnected");
  const errStr =
    metrics.errorsCount > 0 ? colors.yellow(String(metrics.errorsCount)) : colors.green("0");
  const healthStr = formatHealthSuffix(metrics, sep);
  const clientsStr = formatClientsSummary(adapterName, metrics);
  return `${connStr}${clientsStr ? sep + clientsStr : ""}${sep}${formatCount(metrics.messagesPublished)} ${throughputVerb}${sep}${errStr} errors${healthStr}`;
}

export function renderAssetDetail(
  data: StatusData,
  assetId: string,
  context: StatusRenderContext,
): void {
  const resolvedId = resolveAssetId(data, assetId);
  const asset = data.state.assets.find((i) => i.id === resolvedId);
  if (!asset) {
    const available = data.state.assets.map((i) => i.id).join(", ");
    throw new UsageError(
      `Asset "${assetId}" not found.`,
      `Available assets: ${available || "(none)"}.`,
    );
  }

  const { core } = data.metrics;

  writeOutput();
  writeOutput(
    `  ${colors.bold(colors.cyan(`Asset: ${asset.id}`))} ${colors.dim(`(${asset.model})`)}`,
  );
  writeOutput();

  writeOutput(
    formatKeyValue([
      [colors.dim("Target"), context.adminUrl],
      [colors.dim("UNS Path"), asset.browsePath.join("/")],
      [
        colors.dim("Lifecycle"),
        `${asset.lifecycleStage} (${formatCount(Math.floor(asset.operatingHours))} operating hours)`,
      ],
      [
        colors.dim("Faults"),
        asset.activeFaults.length > 0
          ? colors.yellow(asset.activeFaults.join(", "))
          : colors.green("none"),
      ],
      [colors.dim("Quarantined"), asset.isQuarantined ? colors.red("yes") : colors.green("no")],
      [colors.dim("Engine"), `${core.state} · tick #${formatCount(core.tickCount)}`],
      [colors.dim("Template"), templateIdOf(data, asset.id) ?? colors.dim("standalone")],
    ]),
  );

  writeOutput();
}
