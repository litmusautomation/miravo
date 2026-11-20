import type { LoggedEventPayload, RuntimeEvent, WSMessage } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { colors } from "consola/utils";
import {
  ADMIN_URL_OPTION_DESCRIPTION,
  adminResponseError,
  getAuthenticatedRequestHeaders,
} from "../lib/admin-client.ts";
import {
  EXIT_CODE_INTERRUPTED,
  handleCommandError,
  TransportError,
  writeCliWarning,
} from "../lib/cli-errors.ts";
import type { MiravoCommand } from "../lib/cli-help.ts";
import { resolveFactoryTarget } from "../lib/detached-runtime.ts";
import { parseLogTail } from "../lib/parse.ts";
import { writeOutput, writeStatus } from "../logger.ts";

interface LogsOptions {
  readonly tail?: number;
  readonly follow?: boolean;
  readonly channels?: string;
  readonly json?: boolean;
  readonly adminUrl?: string;
}

const DEFAULT_LOG_CHANNELS = ["faults", "lifecycle", "assets", "engine", "adapters"] as const;
const ALLOWED_LOG_CHANNELS = [...DEFAULT_LOG_CHANNELS, "tick"] as const;
type LogChannel = (typeof ALLOWED_LOG_CHANNELS)[number];

export function registerLogsCommand(program: MiravoCommand): void {
  program
    .command("logs")
    .description("Stream runtime events")
    .option("--tail <n>", "Show the last N events first (1-1000)", parseLogTail)
    .option("--no-follow", "Print history and exit")
    .option(
      "--channels <list>",
      `Channels: ${ALLOWED_LOG_CHANNELS.join(",")} [default: all but tick]`,
    )
    .option("--json", "Print one JSON event per line")
    .option("--admin-url <url>", ADMIN_URL_OPTION_DESCRIPTION)
    .examples([
      ["miravo logs", "Stream events from the factory"],
      ["miravo logs --tail 50 --no-follow", "Print the last 50 events and exit"],
      ["miravo logs --channels faults", "Stream fault events only"],
      ["miravo logs --admin-url http://127.0.0.1:8080", "Stream from a specific factory"],
      ["miravo logs --json", "Print one JSON event per line"],
    ])
    .action(async (options: LogsOptions) => {
      try {
        await logsAction(options);
      } catch (error) {
        handleCommandError(error, options.json);
      }
    });
}

async function logsAction(options: LogsOptions): Promise<void> {
  const target = await resolveFactoryTarget(options.adminUrl);
  const { adminUrl } = target;
  const targetLabel = target.runtime?.name ?? adminUrl;

  const selectedChannels = resolveLogChannels(options.channels);
  const authHeaders = await getAuthenticatedRequestHeaders();

  const tail = options.tail ?? (options.follow === false ? 50 : 0);
  if (tail > 0) {
    try {
      const eventsUrl = `${adminUrl}${ADMIN_API_PREFIX}/events?limit=${tail}`;
      const response = await fetch(eventsUrl, {
        headers: authHeaders,
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok && options.follow === false) {
        throw await adminResponseError(eventsUrl, response);
      }
      if (response.ok) {
        const result = (await response.json()) as { events: readonly Record<string, unknown>[] };
        const events = result.events.filter((event) =>
          eventMatchesChannel(event, selectedChannels),
        );
        for (const event of events) {
          if (options.json) {
            process.stdout.write(`${JSON.stringify({ source: "history", event })}\n`);
            continue;
          }
          writeOutput(formatStreamEvent(event as unknown as StreamEvent));
        }
      }
    } catch (error) {
      if (options.follow === false) {
        if (error instanceof MiravoError) throw error;
        throw new MiravoError(
          `Could not fetch historical events from ${targetLabel}: ${error instanceof Error ? error.message : String(error)}.`,
          "Check the admin URL, credentials, and that Miravo is running, then retry logs --no-follow.",
        );
      }
      if (!options.json) {
        writeCliWarning(`could not fetch historical events from ${targetLabel}`);
      }
    }
  }

  if (options.follow === false) return;

  const wsUrl = toWebSocketUrl(adminUrl);

  const ws = new WebSocket(wsUrl, { headers: authHeaders });
  let connected = false;
  let userInitiatedClose = false;
  let connectionFailure: TransportError | null = null;

  const cleanup = (signal: NodeJS.Signals): void => {
    userInitiatedClose = true;
    if (!options.json) {
      writeStatus(colors.dim("Stopping log stream..."));
    }
    ws.close();
    process.exitCode = signal === "SIGINT" ? EXIT_CODE_INTERRUPTED : 0;
    process.stdout.write("", () => {});
  };
  const onSigint = (): void => cleanup("SIGINT");
  const onSigterm = (): void => cleanup("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  try {
    if (!options.json) {
      writeStatus(colors.dim(`Connecting to ${targetLabel}...`));
    }

    ws.onopen = () => {
      connected = true;
      ws.send(JSON.stringify({ type: "subscribe", channels: selectedChannels }));
      if (!options.json) {
        writeStatus(
          `${colors.dim("Connected to")} ${targetLabel} ${colors.dim(`(channels: ${selectedChannels.join(", ")})`)}`,
        );
        writeStatus(colors.dim("Waiting for events... (Ctrl+C to stop)"));
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as WSMessage;
        if (msg.type !== "runtime:event") return;
        const streamEvent = toStreamEvent(msg.event);
        if (options.json) {
          process.stdout.write(`${JSON.stringify({ source: "live", event: streamEvent })}\n`);
          return;
        }
        writeOutput(formatStreamEvent(streamEvent));
      } catch {}
    };

    ws.onerror = () => {
      if (!connected) {
        connectionFailure = new TransportError(
          `cannot reach Miravo at ${adminUrl}`,
          "Start one with 'miravo start -d', or pass --admin-url <url>.",
        );
        ws.close();
        return;
      }
      if (!options.json) {
        writeStatus(`Connection lost to ${targetLabel}.`);
      }
    };

    await new Promise<void>((resolve) => {
      ws.onclose = () => {
        if (!connected && !userInitiatedClose && connectionFailure === null) {
          connectionFailure = new TransportError(
            `cannot reach Miravo at ${adminUrl}`,
            "Start one with 'miravo start -d', or pass --admin-url <url>.",
          );
        }
        if (connected && !userInitiatedClose && !options.json) {
          writeStatus(`Log stream closed by ${targetLabel}.`);
        }
        resolve();
      };
    });

    if (connectionFailure) {
      throw connectionFailure;
    }

    if (!userInitiatedClose) {
      process.exit(2);
    }
  } finally {
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
}

function resolveLogChannels(rawChannels?: string): LogChannel[] {
  if (rawChannels === undefined) {
    return [...DEFAULT_LOG_CHANNELS];
  }

  const channels = rawChannels
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (channels.length === 0) {
    throw new MiravoError(
      "No log channels provided.",
      `Pass --channels with comma-separated values (${ALLOWED_LOG_CHANNELS.join(", ")}).`,
    );
  }

  const invalid = channels.filter(
    (channel) => !ALLOWED_LOG_CHANNELS.includes(channel as (typeof ALLOWED_LOG_CHANNELS)[number]),
  );
  if (invalid.length > 0) {
    throw new MiravoError(
      `Unknown log channel(s): ${invalid.join(", ")}.`,
      `Valid channels: ${ALLOWED_LOG_CHANNELS.join(", ")}.`,
    );
  }

  return [...new Set(channels)] as LogChannel[];
}

function eventMatchesChannel(
  event: Record<string, unknown>,
  channels: readonly LogChannel[],
): boolean {
  const type = typeof event["type"] === "string" ? event["type"] : undefined;
  if (!type) return false;

  if (type.startsWith("fault:")) return channels.includes("faults");
  if (type.startsWith("lifecycle:")) return channels.includes("lifecycle");
  if (type.startsWith("asset:") || type.startsWith("template:")) return channels.includes("assets");
  if (type.startsWith("engine:")) return channels.includes("engine");
  if (type.startsWith("adapter:")) return channels.includes("adapters");
  if (type === "runtime:tick" || type.startsWith("tick:")) return channels.includes("tick");
  return false;
}

function toWebSocketUrl(adminUrl: string): string {
  const url = new URL(adminUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${ADMIN_API_PREFIX}/ws`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

type AdapterStreamEvent =
  | { readonly type: "adapter:enabled"; readonly name: string; readonly endpoint: string }
  | { readonly type: "adapter:disabled"; readonly name: string };

type StreamEvent = LoggedEventPayload | AdapterStreamEvent;

function toStreamEvent(evt: RuntimeEvent): StreamEvent {
  switch (evt.kind) {
    case "fault:triggered":
      return {
        type: "fault:triggered",
        assetId: evt.assetId,
        fault: evt.fault,
        effects: evt.effects,
      };
    case "fault:cleared":
      return { type: "fault:cleared", assetId: evt.assetId, fault: evt.fault };
    case "lifecycle:changed":
      return {
        type: "lifecycle:changed",
        assetId: evt.assetId,
        from: evt.from,
        to: evt.to,
        operatingHours: evt.operatingHours,
      };
    case "asset:maintenance":
      return {
        type: "asset:maintenance",
        assetId: evt.assetId,
        from: evt.from,
        to: evt.to,
        operatingHours: evt.operatingHours,
        reason: evt.reason,
      };
    case "asset:created":
      return {
        type: "asset:created",
        assetId: evt.id,
        assetType: evt.assetType,
        browsePath: evt.browsePath,
      };
    case "asset:removed":
      return { type: "asset:removed", assetId: evt.id };
    case "template:loaded":
    case "template:unloaded":
      return { type: evt.kind, templateId: evt.templateId, assetCount: evt.assetCount };
    case "engine:state":
      return { type: "engine:state-changed", from: evt.from, to: evt.to };
    case "engine:error":
      return {
        type: "engine:error",
        context: evt.context,
        message: evt.message,
        ...(evt.fix ? { fix: evt.fix } : {}),
      };
    case "adapter:enabled":
      return { type: "adapter:enabled", name: evt.name, endpoint: evt.endpoint };
    case "adapter:disabled":
      return { type: "adapter:disabled", name: evt.name };
    default: {
      const unreachable: never = evt;
      return unreachable;
    }
  }
}

function formatStreamEvent(evt: StreamEvent): string {
  switch (evt.type) {
    case "fault:triggered":
      return `${colors.red("[fault:triggered]")} ${evt.assetId} · ${evt.fault}`;
    case "fault:cleared":
      return `${colors.green("[fault:cleared]")} ${evt.assetId} · ${evt.fault}`;
    case "lifecycle:changed":
      return `${colors.blue("[lifecycle:changed]")} ${evt.assetId} · ${evt.from} → ${evt.to}`;
    case "asset:maintenance":
      return `${colors.blue("[asset:maintenance]")} ${evt.assetId} · ${evt.from} → ${evt.to}`;
    case "asset:created":
      return `${colors.cyan("[asset:created]")} ${evt.assetId} · ${evt.assetType}`;
    case "asset:removed":
      return `${colors.yellow("[asset:removed]")} ${evt.assetId}`;
    case "template:loaded":
    case "template:unloaded":
      return `${colors.cyan(`[${evt.type}]`)} ${evt.templateId} · ${evt.assetCount} assets`;
    case "engine:state-changed":
      return `${colors.magenta("[engine:state-changed]")} ${evt.from} → ${evt.to}`;
    case "engine:error": {
      const fix = evt.fix ? ` (fix: ${evt.fix})` : "";
      return `${colors.red("[engine:error]")} ${evt.context} · ${evt.message}${fix}`;
    }
    case "adapter:enabled":
      return `${colors.cyan("[adapter:enabled]")} ${evt.name} · ${evt.endpoint}`;
    case "adapter:disabled":
      return `${colors.yellow("[adapter:disabled]")} ${evt.name}`;
    case "integration:resource": {
      const failure = evt.status === "failed" && evt.error ? ` · ${evt.error}` : "";
      return `${colors.cyan("[integration:resource]")} ${evt.operationType} ${evt.resourceType} ${evt.resourceName} · ${evt.action} ${evt.status}${failure}`;
    }
    case "integration:operation":
      return `${colors.cyan("[integration:operation]")} ${evt.operationType} ${evt.templateId} · ${evt.applied} applied, ${evt.failed} failed`;
    default: {
      const unreachable: never = evt;
      return unreachable;
    }
  }
}
