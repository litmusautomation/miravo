import type { AssetDetail, MemberScalar } from "@miravo/shared";
import { CONTROL_CMD_TIMEOUT_MS, isScalarCompatibleWithDataType } from "@miravo/shared";
import { ADMIN_API_PREFIX, AssetDetailSchema } from "@miravo/shared/admin";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  adminResponseError,
  executeAdminCommand,
  getAuthenticatedRequestHeaders,
  TIMEOUT_OPTION_DESCRIPTION,
} from "../lib/admin-client.ts";
import {
  handleCommandError,
  handleCommandResult,
  TransportError,
  UsageError,
} from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveRuntimeAdminUrl } from "../lib/detached-runtime.ts";
import { parseTimeoutSeconds } from "../lib/parse.ts";

export interface ControlOptions {
  readonly json?: boolean;
  readonly adminUrl?: string;
  readonly timeout?: number;
}

/** Authenticated type discovery; values are still validated authoritatively when the command executes. */
export async function discoverControlAsset(
  adminUrl: string,
  assetId: string,
  options: ControlOptions,
): Promise<AssetDetail> {
  const url = `${adminUrl}${ADMIN_API_PREFIX}/assets/${encodeURIComponent(assetId)}`;
  const headers = await getAuthenticatedRequestHeaders();
  let response: Response;
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(options.timeout ?? CONTROL_CMD_TIMEOUT_MS),
    });
  } catch {
    throw new TransportError(
      `Cannot read asset "${assetId}" from ${adminUrl}.`,
      "Check the running factory and credentials, or raise --timeout.",
    );
  }
  if (!response.ok) throw await adminResponseError(url, response);
  const parsed = AssetDetailSchema.safeParse(await response.json());
  if (!parsed.success)
    throw new Error("Unexpected asset detail response. Check that CLI and server versions match.");
  return parsed.data;
}

function parseMemberValue(
  raw: string,
  dataType: AssetDetail["controls"]["members"][number]["dataType"],
): MemberScalar {
  let value: MemberScalar;
  switch (dataType) {
    case "String":
      value = raw;
      break;
    case "Boolean":
      if (raw !== "true" && raw !== "false")
        throw new UsageError("Invalid Boolean value.", "Pass true or false.");
      value = raw === "true";
      break;
    case "Double":
    case "Float":
    case "Int32":
    case "UInt16":
    case "UInt32":
      value = raw.trim() === "" ? Number.NaN : Number(raw);
      break;
    default: {
      const exhaustive: never = dataType;
      return exhaustive;
    }
  }
  if (!isScalarCompatibleWithDataType(value, dataType))
    throw new UsageError(
      `Value is incompatible with ${dataType}.`,
      "Pass a finite value of the declared type and integer width.",
    );
  return value;
}

export function registerWriteCommand(program: MiravoCommand): void {
  program
    .command("write")
    .argument("<asset>", "Asset ID")
    .argument("<member>", "Writable, unbound member name")
    .argument("<value>", "Value parsed using the declared member type")
    .description("Write a declared writable member on a running asset")
    .option("--json", "Machine-readable JSON output")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .option("--timeout <seconds>", TIMEOUT_OPTION_DESCRIPTION, parseTimeoutSeconds)
    .notes(
      "Strings are literal text; Booleans accept true/false.\nNumbers must match the declared type. Rejected writes change nothing.",
    )
    .examples([
      ["miravo write pump-001 run_command false --json"],
      ["miravo write pump-001 setpoint -- -5"],
    ])
    .action(async (assetId: string, member: string, raw: string, options: ControlOptions) => {
      try {
        const adminUrl = await resolveRuntimeAdminUrl(options.adminUrl);
        const detail = await discoverControlAsset(adminUrl, assetId, options);
        const declared = detail.controls.members.find((candidate) => candidate.name === member);
        if (!declared) {
          handleCommandResult(
            {
              success: false,
              message: `Member "${member}" is not an available control.`,
              error: "Select a writable, unbound member from the asset controls.",
            },
            options.json,
          );
          return;
        }
        const value = parseMemberValue(raw, declared.dataType);
        const result = await executeAdminCommand(
          adminUrl,
          { type: "setMember", assetId, member, value },
          options.timeout ?? CONTROL_CMD_TIMEOUT_MS,
          options.json,
        );
        handleCommandResult(result, options.json);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}
