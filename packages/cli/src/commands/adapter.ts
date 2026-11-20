import type { EngineCommand, ManifestTag } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS } from "@miravo/shared";
import { colors } from "consola/utils";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  executeAdminCommand,
  getManifest,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import { handleCommandError, handleCommandResult, writeCliWarning } from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parsePositiveInt, parseTimeoutSeconds } from "../lib/parse.ts";
import { writeOutput } from "../logger.ts";
import { formatTable } from "../output.ts";

interface AdapterOptions {
  readonly port?: number;
  readonly host?: string;
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerAdapterCommand(program: MiravoCommand): void {
  const adapter = program
    .command("adapter")
    .description("Manage protocol adapters")
    .examples([
      ["miravo adapter enable mqtt", "Enable the MQTT adapter"],
      ["miravo adapter inspect modbus", "Show the Modbus register map"],
      ["miravo adapter disable opcua", "Disable the OPC UA adapter"],
    ]);

  adapter
    .command("enable <name>")
    .description("Enable a protocol adapter")
    .option("-p, --port <number>", "Adapter port", parsePositiveInt)
    .option("--host <host>", "Adapter bind host")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo adapter enable mqtt", "Enable the MQTT adapter"],
      ["miravo adapter enable opcua -p 4841", "Enable OPC UA on port 4841"],
    ])
    .action(async (name: string, options: AdapterOptions) => {
      try {
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const config: Record<string, unknown> = {};
        if (options.port !== undefined) config["port"] = options.port;
        if (options.host !== undefined) config["host"] = options.host;
        const command: EngineCommand = {
          type: "enableAdapter",
          adapter: name,
          ...(Object.keys(config).length > 0 ? { config } : {}),
        };
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  adapter
    .command("disable <name>")
    .description("Disable a protocol adapter")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([["miravo adapter disable mqtt", "Disable the MQTT adapter"]])
    .action(async (name: string, options: AdapterOptions) => {
      try {
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const command: EngineCommand = { type: "disableAdapter", adapter: name };
        const result = await executeAdminCommand(adminUrl, command, timeoutMs, options.json);
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  const inspectAction = async (name: string | undefined, options: AdapterOptions) => {
    try {
      const adapterName = name ?? "modbus";
      const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
      const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
      const manifest = await getManifest(adminUrl, timeoutMs, options.json);

      const allTags = manifest.tags;
      if (!allTags || allTags.length === 0) {
        writeCliWarning("no tags found");
        return;
      }

      const tags = allTags.filter((tag) => tag.protocols[adapterName] !== undefined);

      if (tags.length === 0) {
        writeCliWarning(`no tags found for the ${adapterName} adapter`);
        return;
      }

      if (options.json) {
        const filtered = tags.map((tag) => ({
          ...tag,
          protocols: { [adapterName]: tag.protocols[adapterName] },
        }));
        process.stdout.write(`${JSON.stringify(filtered, null, 2)}\n`);
        return;
      }

      if (adapterName === "modbus") {
        renderModbusTable(tags);
      } else if (adapterName === "s7") {
        renderS7Table(tags);
      } else if (adapterName === "opcua") {
        renderOpcuaTable(tags);
      } else {
        renderMqttTable(tags, adapterName);
      }
    } catch (error) {
      handleCommandError(error, options.json);
    }
  };

  adapter
    .command("inspect [name]")
    .description("Show an adapter's tag map")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo adapter inspect modbus", "Show the Modbus register map"],
      ["miravo adapter inspect opcua", "Show the OPC UA node map"],
      ["miravo adapter inspect mqtt", "Show the MQTT topic map"],
      ["miravo adapter inspect --json", "Print the Modbus map as JSON"],
    ])
    .action(inspectAction);
}

function renderModbusTable(tags: ManifestTag[]): void {
  const assetCount = new Set(tags.map((tag) => tag.asset)).size;
  writeOutput(
    `Register Map — ${colors.bold(String(tags.length))} entries, ${colors.bold(String(assetCount))} assets`,
  );
  writeOutput();

  const rows = tags.map((tag) => {
    const modbus = tag.protocols["modbus"] ?? {};
    return {
      address: String(modbus["address"] ?? ""),
      count: String(modbus["count"] ?? ""),
      asset: tag.asset,
      member: tag.member,
      type: String(modbus["registerType"] ?? ""),
      access: tag.access,
    };
  });

  writeOutput(
    formatTable(
      {
        address: colors.dim("Address"),
        count: colors.dim("Regs"),
        asset: colors.dim("Asset"),
        member: colors.dim("Member"),
        type: colors.dim("Type"),
        access: colors.dim("Access"),
      },
      rows,
    ),
  );
  writeOutput();
}

function renderOpcuaTable(tags: ManifestTag[]): void {
  const assetCount = new Set(tags.map((tag) => tag.asset)).size;
  writeOutput(
    `OPC UA — ${colors.bold(String(tags.length))} tags, ${colors.bold(String(assetCount))} assets`,
  );
  writeOutput();

  const rows = tags.map((tag) => {
    const opcua = tag.protocols["opcua"] ?? {};
    return {
      nodeId: String(opcua["nodeId"] ?? ""),
      asset: tag.asset,
      member: tag.member,
      dataType: tag.dataType,
      access: tag.access,
    };
  });

  writeOutput(
    formatTable(
      {
        nodeId: colors.dim("NodeId"),
        asset: colors.dim("Asset"),
        member: colors.dim("Member"),
        dataType: colors.dim("Type"),
        access: colors.dim("Access"),
      },
      rows,
    ),
  );
  writeOutput();
}

function renderMqttTable(tags: ManifestTag[], protocol = "mqtt"): void {
  const assetCount = new Set(tags.map((tag) => tag.asset)).size;
  writeOutput(
    `${protocol === "sparkplug" ? "Sparkplug B" : "MQTT"} — ${colors.bold(String(tags.length))} tags, ${colors.bold(String(assetCount))} assets`,
  );
  writeOutput();

  const rows = tags.map((tag) => {
    const mqtt = tag.protocols[protocol] ?? {};
    return {
      topic: String(mqtt["topic"] ?? ""),
      ...(protocol === "sparkplug" ? { metric: String(mqtt["metric"] ?? "") } : {}),
      asset: tag.asset,
      member: tag.member,
      dataType: tag.dataType,
      access: tag.access,
      unit: String(tag.unit ?? ""),
    };
  });

  writeOutput(
    formatTable(
      {
        topic: colors.dim("Topic"),
        ...(protocol === "sparkplug" ? { metric: colors.dim("Metric") } : {}),
        asset: colors.dim("Asset"),
        member: colors.dim("Member"),
        dataType: colors.dim("Type"),
        access: colors.dim("Access"),
        unit: colors.dim("Unit"),
      },
      rows,
    ),
  );
  writeOutput();
}

function renderS7Table(tags: ManifestTag[]): void {
  writeOutput(`S7 Data Blocks — ${tags.length} entries`);
  writeOutput(
    formatTable(
      {
        asset: colors.dim("Asset"),
        member: colors.dim("Member"),
        address: colors.dim("Address"),
        type: colors.dim("Type"),
        access: colors.dim("Access"),
      },
      tags.map((tag) => {
        const s7 = tag.protocols["s7"] ?? {};
        return {
          asset: tag.asset,
          member: tag.member,
          address: String(s7["address"] ?? ""),
          type: String(s7["dataType"] ?? tag.dataType),
          access: tag.access,
        };
      }),
    ),
  );
}
