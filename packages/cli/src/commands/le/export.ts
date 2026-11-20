import type { ProtocolName } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS, MiravoError } from "@miravo/shared";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  getManifest,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../../lib/admin-client.ts";
import { resolveCatalogModel } from "../../lib/catalog-models.ts";
import { handleCommandError, writeCliWarning } from "../../lib/cli-errors.ts";
import type { MiravoCommand } from "../../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../../lib/detached-runtime.ts";
import { LE_DRIVER_NAMES } from "../../lib/le/le-drivers.ts";
import { parseExposedPorts } from "../../lib/le/le-endpoint.ts";
import { MODBUS_VALUE_TYPE, OPCUA_VALUE_TYPE, S7_VALUE_TYPE } from "../../lib/le/le-value-types.ts";
import { assertOutputWritable } from "../../lib/output-file.ts";
import { parseTimeoutSeconds } from "../../lib/parse.ts";
import { createCatalog, resolveTemplateReference } from "../../lib/template-locator.ts";
import { writeOutput } from "../../logger.ts";
import { buildLeDtJsonFromSchema } from "../start/catalog-le-dt.ts";
import { buildModelSchemaFromYaml } from "../start/catalog-model-schema.ts";
import { exportLeTemplateFiles } from "./export-template.ts";

const VALID_PROTOCOLS = ["opcua", "modbus", "mqtt", "s7"] as const;

/** LE DeviceHub CSV header — matches real LE export format. */
const LE_CSV_HEADER =
  "deviceId,deviceName,driverName,name,tagName,description,valueType,registerId,publishCoV,tagFormula,metaData,Retain,Qos,DB,address,count,pollingInterval,endianness";

interface ExportLeTagsOptions {
  readonly device: string;
  readonly protocol: string;
  readonly asset?: string;
  readonly output?: string;
  readonly force?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

export function registerLeExportCommand(le: MiravoCommand): void {
  const exportCmd = le
    .command("export")
    .description("Generate Litmus Edge import files")
    .examples([
      ["miravo le export template -t smart-factory", "Write template JSON and tags CSV"],
      ["miravo le export dt centrifugal-pump", "Print a model as a Digital Twin"],
      ["miravo le export tags --device cnc_001 --protocol opcua", "Print runtime tags as CSV"],
    ]);

  interface ExportLeOptions {
    readonly template: string;
    readonly sourceHostname: string;
    readonly protocol?: string;
    readonly exposedPort?: string[];
    readonly output?: string;
    readonly force?: boolean;
    readonly json?: boolean;
  }

  exportCmd
    .command("template")
    .description("Generate a Litmus Edge template and tags CSV")
    .requiredOption("-t, --template <id>", "Template ID, name, or path")
    .option("--source-hostname <host>", "Host Litmus Edge uses to reach Miravo", "localhost")
    .option("--protocol <name>", "Export only this protocol: opcua, modbus, mqtt, or s7")
    .option(
      "--exposed-port <protocol=port>",
      "Port Litmus Edge dials instead, e.g. modbus=5502",
      (value: string, prev: string[] = []) => [...prev, value],
    )
    .option("-o, --output <prefix>", "Output file prefix [default: template ID]")
    .option("--force", "Overwrite existing output files", false)
    .option("--json", "Machine-readable JSON output")
    .examples([
      ["miravo le export template -t smart-factory", "Export every asset"],
      ["miravo le export template -t smart-factory --protocol opcua", "Export one protocol"],
      ["miravo le export template -t smart-factory --exposed-port modbus=5502"],
      ["miravo le export template -t ./my.miravo.yaml", "Export a template file"],
      ["miravo le export template -t smart-factory -o ./out/sf", "Choose the output prefix"],
    ])
    .action(async (options: ExportLeOptions) => {
      try {
        if (
          options.protocol &&
          !VALID_PROTOCOLS.includes(options.protocol as (typeof VALID_PROTOCOLS)[number])
        ) {
          throw new MiravoError(
            `Unknown protocol "${options.protocol}".`,
            `Use one of: ${VALID_PROTOCOLS.join(", ")}.`,
          );
        }

        const catalog = createCatalog();
        const templateRef = await resolveTemplateReference(options.template, catalog);
        const result = await exportLeTemplateFiles({
          templatePath: templateRef.path,
          templateRef: options.template,
          templateId: templateRef.templateId,
          catalog,
          host: options.sourceHostname,
          protocol: options.protocol as ProtocolName | undefined,
          exposedPorts: parseExposedPorts(options.exposedPort),
          rawExposedPorts: options.exposedPort ?? [],
          output: options.output,
          force: options.force,
        });

        if (options.json) {
          process.stdout.write(
            `${JSON.stringify(
              {
                assetCount: result.assetCount,
                protocolCounts: Object.fromEntries(result.protocolCounts),
                jsonPath: result.jsonPath,
                csvPath: result.csvPath,
                ...(result.warning ? { warning: result.warning } : {}),
              },
              null,
              2,
            )}\n`,
          );
          return;
        }

        const summary = [...result.protocolCounts].map(([p, n]) => `${p}: ${n}`).join(", ");
        writeOutput(`Exported ${result.assetCount} asset(s) (${summary})`);
        writeOutput(`Template  ${result.jsonPath}`);
        writeOutput(`Tags CSV  ${result.csvPath}`);
        if (result.warning) writeCliWarning(result.warning);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });

  exportCmd
    .command("tags")
    .description("Export runtime tags as DeviceHub CSV")
    .requiredOption("--device <name>", "Device name for the CSV deviceName column")
    .requiredOption("--protocol <name>", "Protocol to export: opcua, modbus, mqtt, or s7")
    .option("--asset <id>", "Export only this asset's tags")
    .option("-o, --output <file>", "Write the CSV to a file")
    .option("--force", "Overwrite an existing output file", false)
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .examples([
      ["miravo le export tags --device cnc_001 --protocol opcua", "Print the CSV"],
      ["miravo le export tags --device cnc_001 --protocol modbus --asset cnc-001"],
      [
        "miravo le export tags --device cnc_001 --protocol mqtt -o tags.csv",
        "Write the CSV to a file",
      ],
    ])
    .action(async (options: ExportLeTagsOptions) => {
      try {
        if (!VALID_PROTOCOLS.includes(options.protocol as (typeof VALID_PROTOCOLS)[number])) {
          throw new MiravoError(
            `Unknown protocol "${options.protocol}".`,
            `Use one of: ${VALID_PROTOCOLS.join(", ")}.`,
          );
        }

        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const timeoutMs = options.timeout ?? CONTROL_CMD_TIMEOUT_MS;
        const manifest = await getManifest(adminUrl, timeoutMs);

        const allTags = manifest.tags;

        if (!allTags || allTags.length === 0) {
          writeCliWarning("no tags found in the manifest");
          return;
        }

        const filteredTags = options.asset
          ? allTags.filter((tag) => tag.asset === options.asset)
          : allTags;

        if (filteredTags.length === 0) {
          writeCliWarning(
            options.asset
              ? `no tags found for asset "${options.asset}"`
              : "no tags found in the manifest",
          );
          return;
        }

        const protocol = options.protocol;
        const driverName = LE_DRIVER_NAMES[protocol as keyof typeof LE_DRIVER_NAMES] ?? protocol;
        const deviceName = options.device;

        const csvRows = [LE_CSV_HEADER];
        let totalRows = 0;

        for (const tag of filteredTags) {
          const protocols = tag.protocols;
          const memberName = tag.member;
          const browsePath = tag.browsePath;
          const dataType = tag.dataType;
          const unit = tag.unit;
          const euRangeRaw = tag.euRange;
          const euRange =
            Array.isArray(euRangeRaw) &&
            euRangeRaw.length === 2 &&
            typeof euRangeRaw[0] === "number" &&
            typeof euRangeRaw[1] === "number"
              ? ([euRangeRaw[0], euRangeRaw[1]] as [number, number])
              : undefined;
          const model = tag.model;
          const asset = tag.asset;
          const access = tag.access;
          const protocolData = protocols?.[protocol];
          if (!protocolData) continue; // tag not exposed on this protocol (e.g. String on Modbus, property on MQTT)

          csvRows.push(
            buildRow(protocol, {
              deviceName,
              driverName,
              memberName,
              browsePath,
              dataType,
              protocolData,
              model,
              asset: asset,
              access,
              ...(unit !== undefined && { unit }),
              ...(euRange !== undefined && { euRange }),
            }),
          );
          totalRows++;
        }

        const csv = `${csvRows.join("\n")}\n`;

        if (options.output) {
          await assertOutputWritable(options.output, options.force);
          await Bun.write(options.output, csv);
          writeOutput(`Wrote ${totalRows} tags to ${options.output}`);
        } else {
          process.stdout.write(csv);
        }
      } catch (error) {
        handleCommandError(error);
      }
    });

  // -------------------------------------------------------------------------
  // miravo le export dt — export a model as Litmus Edge Digital Twin JSON
  // -------------------------------------------------------------------------

  exportCmd
    .command("dt <model>")
    .description("Generate a Litmus Edge Digital Twin")
    .option("-o, --output <file>", "Write the JSON to a file")
    .option("--force", "Overwrite an existing output file", false)
    .examples([
      ["miravo le export dt centrifugal-pump", "Print the Digital Twin JSON"],
      ["miravo le export dt centrifugal-pump -o pump.le-dt.json", "Write it to a file"],
    ])
    .action(
      async (
        model: string,
        options: {
          readonly output?: string;
          readonly force?: boolean;
        },
      ) => {
        try {
          const catalog = createCatalog();
          const modelPath = (await resolveCatalogModel(catalog, model)).path;
          const schema = await buildModelSchemaFromYaml(modelPath);
          const json = buildLeDtJsonFromSchema(schema);

          if (options.output) {
            await assertOutputWritable(options.output, options.force);
            await Bun.write(options.output, json);
            writeOutput(`Wrote Digital Twin JSON to ${options.output}`);
          } else {
            process.stdout.write(json);
          }
        } catch (error) {
          handleCommandError(error);
        }
      },
    );
}

interface RowInput {
  readonly deviceName: string;
  readonly driverName: string;
  readonly memberName: string;
  readonly browsePath: string;
  readonly dataType: string;
  readonly protocolData: Record<string, unknown> | undefined;
  readonly unit?: string;
  readonly euRange?: readonly [number, number];
  readonly model: string;
  readonly asset: string;
  readonly access: string;
}

function buildRow(protocol: string, input: RowInput): string {
  switch (protocol) {
    case "mqtt":
      return buildMqttRow(input);
    case "opcua":
      return buildOpcuaRow(input);
    case "modbus":
      return buildModbusRow(input);
    case "s7":
      return buildS7Row(input);
    default: {
      const _exhaustive: never = protocol as never;
      throw new Error(`Unsupported LE export protocol: "${_exhaustive}"`);
    }
  }
}

function buildMqttRow(input: RowInput): string {
  const topic =
    typeof input.protocolData?.["topic"] === "string"
      ? input.protocolData["topic"]
      : `${input.browsePath}/${input.memberName}`;

  return [
    "", // deviceId
    esc(input.deviceName),
    esc(input.driverName),
    esc(topic), // name = MQTT topic
    esc(input.memberName), // tagName
    "", // description
    "string", // valueType — MQTT is always string
    "", // registerId
    "false", // publishCoV
    "", // tagFormula
    buildMetaData(input), // metaData
    "Disable", // Retain
    "0", // Qos
    "", // DB
    "", // address
    "", // count
    "", // pollingInterval
    "", // endianness
  ].join(",");
}

function buildOpcuaRow(input: RowInput): string {
  const nodeId =
    typeof input.protocolData?.["nodeId"] === "string"
      ? input.protocolData["nodeId"]
      : `ns=1;s=${input.browsePath}/${input.memberName}`;
  const valueType = OPCUA_VALUE_TYPE[input.dataType] ?? "string";

  return [
    "", // deviceId
    esc(input.deviceName),
    esc(input.driverName),
    esc(nodeId), // name = OPC UA NodeId
    esc(input.memberName), // tagName
    "", // description
    valueType,
    "", // registerId
    "false", // publishCoV
    "", // tagFormula
    buildMetaData(input), // metaData
    "", // Retain
    "", // Qos
    "", // DB
    "", // address
    "", // count
    "", // pollingInterval
    "", // endianness
  ].join(",");
}

function buildModbusRow(input: RowInput): string {
  const registerType = String(input.protocolData?.["registerType"] ?? "");
  const valueType = MODBUS_VALUE_TYPE[registerType] ?? modbusValueTypeFromDataType(input.dataType);
  const address = input.protocolData?.["address"];

  return [
    "", // deviceId
    esc(input.deviceName),
    esc(input.driverName),
    "H", // name = Holding register
    esc(input.memberName), // tagName
    "", // description
    valueType,
    "", // registerId
    "false", // publishCoV
    "", // tagFormula
    buildMetaData(input), // metaData
    "", // Retain
    "", // Qos
    "", // DB
    typeof address === "number" ? String(address) : "0", // address
    "1", // LE value count; valueType controls register width
    "1.0000000000", // pollingInterval
    "AB CD", // endianness (big-endian — matches Miravo Modbus)
  ].join(",");
}

function buildS7Row(input: RowInput): string {
  const dbNumber = input.protocolData?.["dbNumber"];
  const byteOffset = input.protocolData?.["byteOffset"];
  if (typeof dbNumber !== "number" || typeof byteOffset !== "number")
    throw new MiravoError(
      `Missing runtime S7 address for "${input.asset}/${input.memberName}".`,
      "Inspect the running manifest and re-export after the S7 adapter has started.",
    );
  const bit = input.dataType === "Boolean";

  return [
    "", // deviceId
    esc(input.deviceName),
    esc(input.driverName),
    bit ? "DB(bit)" : "DB", // name = S7 area
    esc(input.memberName), // tagName
    "", // description
    S7_VALUE_TYPE[input.dataType] ?? "lreal",
    "", // registerId
    "false", // publishCoV
    "", // tagFormula
    buildMetaData(input), // metaData
    "", // Retain
    "", // Qos
    String(dbNumber), // DB
    String(bit ? byteOffset * 10 : byteOffset), // address; DB(bit) is byte * 10 + bit
    "1", // count
    "1.0000000000", // pollingInterval in seconds
    "", // endianness
  ].join(",");
}

function modbusValueTypeFromDataType(dataType: string): string {
  switch (dataType) {
    case "Double":
    case "Float":
      return "float32";
    case "Int32":
      return "int32";
    case "UInt32":
      return "uint32";
    case "Boolean":
    case "UInt16":
      return "word";
    default:
      return "float32";
  }
}

function esc(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildMetaData(input: RowInput): string {
  const unsPath = input.browsePath ? `${input.browsePath}/${input.memberName}` : input.memberName;

  const meta: Record<string, unknown> = {
    uns_path: unsPath,
    model: input.model,
    asset: input.asset,
    access: input.access,
  };

  if (input.unit != null) meta["unit"] = input.unit;
  if (input.euRange != null) {
    meta["eu_range_min"] = String(input.euRange[0]);
    meta["eu_range_max"] = String(input.euRange[1]);
  }

  return esc(JSON.stringify(meta));
}
