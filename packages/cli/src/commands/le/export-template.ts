import type { ContentCatalog } from "@miravo/core";
import type { ProtocolName } from "@miravo/shared";
import { LE_PROTOCOL_ORDER } from "../../lib/le/le-drivers.ts";
import {
  buildDesiredStateFromTemplate,
  skippedAssetProtocols,
} from "../../lib/le/le-static-planner.ts";
import { buildLeExport } from "../../lib/le/le-template-exporter.ts";
import { resolveMiravoId } from "../../lib/miravo-id.ts";
import { assertOutputWritable } from "../../lib/output-file.ts";

interface ExportLeTemplateInput {
  readonly templatePath: string;
  readonly templateRef: string;
  readonly templateId: string | undefined;
  readonly catalog: ContentCatalog;
  readonly host: string;
  readonly protocol?: ProtocolName | undefined;
  readonly exposedPorts: Partial<Record<ProtocolName, number>> | undefined;
  readonly rawExposedPorts: readonly string[];
  readonly output?: string | undefined;
  readonly force?: boolean | undefined;
}

interface ExportLeTemplateResult {
  readonly jsonPath: string;
  readonly csvPath: string;
  readonly assetCount: number;
  /** Assets per protocol, in opcua/modbus/mqtt/s7 order. */
  readonly protocolCounts: ReadonlyMap<ProtocolName, number>;
  readonly warning?: string | undefined;
}

/**
 * Writes one LE template + tags CSV covering every asset. With `protocol`, only that
 * protocol is exported and assets scoped elsewhere are reported in `warning` together with
 * the way to export them.
 */
export async function exportLeTemplateFiles(
  input: ExportLeTemplateInput,
): Promise<ExportLeTemplateResult> {
  const { templateId, desired, skippedAssets } = await buildDesiredStateFromTemplate({
    templatePath: input.templatePath,
    templateId: input.templateId,
    catalog: input.catalog,
    sourceHostname: input.host,
    protocol: input.protocol,
    exposedPorts: input.exposedPorts,
  });
  const { templateJson, tagsCSV } = buildLeExport(desired, templateId, await resolveMiravoId());

  const prefix = input.output ?? (input.protocol ? `${templateId}-${input.protocol}` : templateId);
  const jsonPath = `${prefix}.le-template.json`;
  const csvPath = `${prefix}-tags.csv`;
  await assertOutputWritable(jsonPath, input.force);
  await assertOutputWritable(csvPath, input.force);
  await Bun.write(jsonPath, templateJson);
  await Bun.write(csvPath, tagsCSV);

  const counts = new Map<ProtocolName, number>();
  for (const device of desired.devices) {
    counts.set(device.protocol, (counts.get(device.protocol) ?? 0) + 1);
  }
  const protocolCounts = new Map(
    LE_PROTOCOL_ORDER.flatMap((protocol) => {
      const count = counts.get(protocol);
      return count === undefined ? [] : [[protocol, count] as const];
    }),
  );

  let warning: string | undefined;
  if (input.protocol && skippedAssets.length > 0) {
    const commands = skippedAssetProtocols(skippedAssets)
      .map((other) => exportCommand(input, other))
      .join("\n  ");
    warning = `${skippedAssets.length} asset(s) not exported: not scoped to ${input.protocol}. Fix: omit --protocol to export every asset in one file, or export the rest separately:\n  ${commands}`;
  }

  return { jsonPath, csvPath, assetCount: desired.devices.length, protocolCounts, warning };
}

function exportCommand(input: ExportLeTemplateInput, protocol: ProtocolName): string {
  const parts = [
    "miravo le export template",
    `-t ${input.templateRef}`,
    `--source-hostname ${input.host}`,
  ];
  parts.push(`--protocol ${protocol}`);
  for (const raw of input.rawExposedPorts) {
    if (raw.startsWith(`${protocol}=`)) parts.push(`--exposed-port ${raw}`);
  }
  if (input.output) parts.push(`-o ${input.output}-${protocol}`);
  return parts.join(" ");
}
