import type { Engine } from "@miravo/core";
import { MiravoError } from "@miravo/shared";
import { colors } from "consola/utils";
import { formatSimDuration } from "../../lib/parse.ts";
import { printSummaryLine } from "../../lib/shutdown.ts";
import { engineLog, faultLog, lifecycleLog } from "../../logger.ts";

function shortId(assetId: string): string {
  const parts = assetId.split("/");
  return parts.length > 2 ? parts.slice(-2).join("/") : assetId;
}

const MAX_ERROR_CONTEXT_KEYS = 256;
const ERROR_CONTEXT_OVERFLOW = "__overflow__";

export function subscribeToEvents(
  engine: Engine,
  errorContextCounts: Map<string, number>,
  runFor?: number,
): () => void {
  const onLifecycle = (event: {
    assetId: string;
    from: string;
    to: string;
    operatingHours: number;
  }): void => {
    lifecycleLog.info(
      `${shortId(event.assetId)} ${event.from} ${colors.dim("\u2192")} ${event.to} ${colors.gray(`(${event.operatingHours.toFixed(0)}h)`)}`,
    );
  };

  const onMaintenance = (event: {
    assetId: string;
    from: string;
    to: string;
    operatingHours: number;
    reason: "manual" | "scheduled";
  }): void => {
    lifecycleLog.info(
      `${shortId(event.assetId)} ${event.reason} maintenance ${event.from} ${colors.dim("\u2192")} ${event.to} ${colors.gray(`(${event.operatingHours.toFixed(0)}h)`)}`,
    );
  };

  const onFaultTriggered = (event: { assetId: string; fault: string }): void => {
    faultLog.warn(`${shortId(event.assetId)} ${colors.bold(event.fault)} triggered`);
  };

  const onFaultCleared = (event: { assetId: string; fault: string }): void => {
    faultLog.info(`${shortId(event.assetId)} ${colors.dim(event.fault)} cleared`);
  };

  const onWarn = (event: { message: string; context: string }): void => {
    engineLog.warn(event.message, { context: event.context });
  };

  const onDebug = (event: { message: string; context: string }): void => {
    engineLog.debug(event.message, { context: event.context });
  };

  const onReset = (event: { assetCount: number; templateCount: number }): void => {
    engineLog.info(
      `factory reset · ${colors.bold(String(event.assetCount))} assets · ${colors.bold(String(event.templateCount))} templates`,
    );
  };

  const onTemplateLoaded = (event: { templateId: string; assetIds: readonly string[] }): void => {
    engineLog.info(
      `template ${colors.bold(event.templateId)} loaded · ${colors.bold(String(event.assetIds.length))} assets`,
    );
  };

  const onTemplateUnloaded = (event: { templateId: string; assetCount: number }): void => {
    engineLog.info(
      `template ${colors.bold(event.templateId)} unloaded · ${colors.bold(String(event.assetCount))} assets`,
    );
  };

  const onError = (event: { context: string; error: Error }): void => {
    incrementErrorContextCount(errorContextCounts, event.context);
    const fix = event.error instanceof MiravoError ? event.error.fix : undefined;
    engineLog.error(event.error, { context: event.context, ...(fix ? { fix } : {}) });
  };

  const onStateChanged = (event: {
    from: "idle" | "running" | "paused" | "stopped";
    to: "idle" | "running" | "paused" | "stopped";
  }): void => {
    if (event.to === "paused" && runFor !== undefined && engine.scheduler.hasReachedPauseTarget()) {
      engineLog.info(
        `Reached --run-for ${formatSimDuration(runFor)} at tick ${engine.scheduler.getTickCount()}; engine paused. Read state, then \`miravo stop\`.`,
      );
    } else if (event.to === "paused") {
      engineLog.info(`factory paused`);
    } else if (event.to === "running" && event.from === "paused") {
      engineLog.info(`factory resumed`);
    }
  };

  engine.bus.on("lifecycle:changed", onLifecycle);
  engine.bus.on("asset:maintenance", onMaintenance);
  engine.bus.on("fault:triggered", onFaultTriggered);
  engine.bus.on("fault:cleared", onFaultCleared);
  engine.bus.on("engine:warn", onWarn);
  engine.bus.on("engine:debug", onDebug);
  engine.bus.on("engine:error", onError);
  engine.bus.on("engine:reset", onReset);
  engine.bus.on("template:loaded", onTemplateLoaded);
  engine.bus.on("template:unloaded", onTemplateUnloaded);
  engine.bus.on("engine:state-changed", onStateChanged);

  return () => {
    engine.bus.off("lifecycle:changed", onLifecycle);
    engine.bus.off("asset:maintenance", onMaintenance);
    engine.bus.off("fault:triggered", onFaultTriggered);
    engine.bus.off("fault:cleared", onFaultCleared);
    engine.bus.off("engine:warn", onWarn);
    engine.bus.off("engine:debug", onDebug);
    engine.bus.off("engine:error", onError);
    engine.bus.off("engine:reset", onReset);
    engine.bus.off("template:loaded", onTemplateLoaded);
    engine.bus.off("template:unloaded", onTemplateUnloaded);
    engine.bus.off("engine:state-changed", onStateChanged);
  };
}

export function normalizeErrorContext(raw: string): string {
  return raw
    .replace(/tick=\d+/g, "tick=*")
    .replace(/asset="[^"]+"/g, 'asset="*"')
    .replace(/model="[^"]+"/g, 'model="*"');
}

export function incrementErrorContextCount(counts: Map<string, number>, rawContext: string): void {
  const normalizedContext = normalizeErrorContext(rawContext);
  if (counts.has(normalizedContext)) {
    counts.set(normalizedContext, (counts.get(normalizedContext) ?? 0) + 1);
    return;
  }

  if (counts.size < MAX_ERROR_CONTEXT_KEYS) {
    counts.set(normalizedContext, 1);
    return;
  }

  counts.set(ERROR_CONTEXT_OVERFLOW, (counts.get(ERROR_CONTEXT_OVERFLOW) ?? 0) + 1);
}

export function startPeriodicSummary(
  engine: Engine,
  intervalSeconds: number,
): ReturnType<typeof setInterval> {
  return setInterval(() => {
    const metrics = engine.getMetrics();
    printSummaryLine(metrics);
  }, intervalSeconds * 1_000);
}
