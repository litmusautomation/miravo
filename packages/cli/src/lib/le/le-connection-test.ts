import { MiravoError } from "@miravo/shared";
import { LEClient, type LERequestOptions } from "./le-client.ts";
import { formatThrownError } from "./le-concurrency.ts";
import type { LEDeviceHub } from "./le-devicehub.ts";
import type { ApplyScope } from "./le-plan.ts";
import type { LETarget } from "./le-targets.ts";
import { DEFAULT_INTEGRATION_ID } from "./le-targets.ts";
import { litmusEdgeVersionWarning } from "./le-version.ts";

type TestLeConnectionResult =
  | {
      readonly connected: true;
      readonly hostname: string;
      readonly sourceHostname: string;
      readonly litmusEdgeVersion?: string | undefined;
      readonly warning?: string | undefined;
    }
  | { readonly connected: false; readonly error: string };

export async function testLeConnection(input: {
  readonly hostname: string;
  readonly apiToken: string;
  readonly sourceHostname: string;
}): Promise<TestLeConnectionResult> {
  try {
    const client = new LEClient({
      hostname: input.hostname,
      apiToken: input.apiToken,
    });
    const { version } = await client.checkDevinfoVersion();
    const warning = litmusEdgeVersionWarning(version);
    return {
      connected: true,
      hostname: input.hostname,
      sourceHostname: input.sourceHostname,
      ...(version ? { litmusEdgeVersion: version } : {}),
      ...(warning ? { warning } : {}),
    };
  } catch (error) {
    return {
      connected: false,
      error: formatThrownError(error),
    };
  }
}

/**
 * Probes only the LE services the scope needs: DeviceHub for devices,
 * Digital Twins for models/assets. A scope never fails on an unused service.
 */
export async function checkLeConnectivity(
  client: LEClient,
  hub: LEDeviceHub,
  scope: readonly ApplyScope[],
  options: LERequestOptions = {},
): Promise<void> {
  if (scope.includes("models") || scope.includes("assets")) await client.checkAuth(options);
  if (scope.includes("devices")) await hub.listDriverGroups(options);
}

export function assertSupportedTargetIntegration(target: LETarget): void {
  if (target.integrationId !== DEFAULT_INTEGRATION_ID) {
    throw new MiravoError(
      `Target "${target.label}" uses unsupported integration "${target.integrationId}".`,
      `Use a target with integration "${DEFAULT_INTEGRATION_ID}" for connection tests.`,
    );
  }
}
