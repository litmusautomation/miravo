import type { IntegrationExposedPorts } from "@miravo/shared";
import { UsageError } from "../cli-errors.ts";
import type { LEClientConfig } from "./le-client.ts";
import type { LETarget } from "./le-targets.ts";
import { getDefaultTarget, getTargetByLabel } from "./le-targets.ts";

async function resolveNamedTarget(targetLabel: string | undefined): Promise<LETarget | undefined> {
  if (!targetLabel) return undefined;
  const target = await getTargetByLabel(targetLabel);
  if (!target) {
    throw new UsageError(
      `Target "${targetLabel}" not found.`,
      "Check the label with `miravo le target list`.",
    );
  }
  return target;
}

export async function resolveLeAuth(opts: {
  target?: string | undefined;
  leHostname?: string | undefined;
}): Promise<LEClientConfig> {
  const named = await resolveNamedTarget(opts.target);
  if (named) {
    return {
      hostname: opts.leHostname || named.hostname,
      apiToken: named.apiToken,
    };
  }

  const hostname = opts.leHostname || Bun.env["LITMUS_EDGE_HOSTNAME"];
  const apiToken = Bun.env["LITMUS_EDGE_API_TOKEN"];

  if (hostname && apiToken) {
    return { hostname, apiToken };
  }

  const defaultTarget = await getDefaultTarget();
  if (defaultTarget) {
    return {
      hostname: hostname || defaultTarget.hostname,
      apiToken: apiToken || defaultTarget.apiToken,
    };
  }

  if (!hostname) {
    throw new UsageError(
      "missing Litmus Edge hostname",
      "Provide --target, --le-hostname, set LITMUS_EDGE_HOSTNAME, or save a target with `miravo le target add`.",
    );
  }
  throw new UsageError(
    "missing Litmus Edge API token",
    "Set LITMUS_EDGE_API_TOKEN, or use --target with a saved target (`miravo le target add --api-token-stdin`).",
  );
}

/**
 * Resolve the endpoint LE dials to reach Miravo. A saved target's exposed ports
 * only apply when that target also supplies the source hostname.
 */
export async function resolveSourceEndpoint(opts: {
  target?: string | undefined;
  sourceHostname?: string | undefined;
  exposedPorts?: IntegrationExposedPorts | undefined;
}): Promise<{
  readonly sourceHostname: string;
  readonly exposedPorts: IntegrationExposedPorts | undefined;
}> {
  const hostname = opts.sourceHostname || Bun.env["MIRAVO_SOURCE_HOSTNAME"];
  if (hostname) return { sourceHostname: hostname, exposedPorts: opts.exposedPorts };

  const target = (await resolveNamedTarget(opts.target)) ?? (await getDefaultTarget());
  if (target) {
    return {
      sourceHostname: target.sourceHostname,
      exposedPorts: opts.exposedPorts ?? target.exposedPorts,
    };
  }

  throw new UsageError(
    "missing source hostname",
    "Provide --target, --source-hostname, set MIRAVO_SOURCE_HOSTNAME, or save a target with `miravo le target add`.",
  );
}
