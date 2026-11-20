import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { Engine } from "@miravo/core";
import { ConfigValidationError, MiravoError } from "@miravo/shared";
import { z } from "zod";

export const STARTUP_TIMEOUT_MS = 30_000;
export const READINESS_PATH_ENV = "MIRAVO_DAEMON_READINESS_PATH";
export const STARTUP_BUDGET_ENV = "MIRAVO_DAEMON_STARTUP_BUDGET_MS";

const endpoint = z
  .string()
  .url()
  .refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && Number(url.port) > 0;
  });
const base = {
  schemaVersion: z.literal(1),
  processId: z.string().min(1),
  pid: z.number().int().positive(),
  protocols: z.record(z.string(), z.string()),
  console: z.object({ url: z.string().nullable(), warning: z.string().nullable() }),
  templateIds: z.array(z.string()),
  seed: z.number(),
  speed: z.number().positive(),
};
export const ReadinessSchema = z.discriminatedUnion("status", [
  z.object({ ...base, status: z.literal("ready"), adminUrl: endpoint }),
  z.object({
    ...base,
    status: z.literal("error"),
    adminUrl: z.null(),
    error: z.object({ code: z.string(), message: z.string(), hint: z.string() }),
  }),
]);
export type StartupReadiness = z.infer<typeof ReadinessSchema>;

export function startupError(error: unknown): { code: string; message: string; hint: string } {
  const sanitize = (text: string): string => {
    let safe = text.replace(
      /([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/@:]+(?::[^\s/@]*)?@)/gi,
      "$1[redacted]@",
    );
    for (const [key, value] of Object.entries(Bun.env)) {
      if (/PASSWORD|SECRET|TOKEN/i.test(key) && value) safe = safe.replaceAll(value, "[redacted]");
    }
    return safe;
  };
  return {
    code:
      error instanceof ConfigValidationError
        ? "VALIDATION_ERROR"
        : error instanceof MiravoError
          ? error.context && /^[A-Z0-9_]+$/.test(error.context)
            ? error.context
            : "STARTUP_FAILED"
          : "INTERNAL_ERROR",
    message: sanitize(error instanceof Error ? error.message : String(error)),
    hint: sanitize(
      error instanceof MiravoError
        ? error.fix
        : "Check the startup log and retry; report unexpected errors with --debug.",
    ),
  };
}

/** Atomic publication; only the parent's unique path is ever touched. */
export async function writeReadiness(path: string, readiness: StartupReadiness): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const draft = `${path}.${process.pid}.tmp`;
  try {
    await Bun.write(draft, JSON.stringify(ReadinessSchema.parse(readiness)));
    await rename(draft, path);
  } finally {
    await rm(draft, { force: true });
  }
}

export async function waitForStartup(engine: Engine, deadline: number): Promise<void> {
  while (performance.now() < deadline) {
    const metrics = engine.getMetrics();
    const enabled = engine.getAvailableAdapters().filter((adapter) => adapter.enabled);
    if (
      metrics.core.tickCount > 0 &&
      (metrics.core.state === "running" || metrics.core.state === "paused") &&
      enabled.every(
        (adapter) =>
          !adapter.pending &&
          metrics.adapters.some(
            (metric) => metric.name === adapter.name && metric.metrics.connected,
          ),
      )
    )
      return;
    if (metrics.core.state === "stopped") break;
    await Bun.sleep(25);
  }
  throw new MiravoError(
    "Startup timed out waiting for engine ticks and connected protocol adapters.",
    "Check listener ports, external broker connectivity and Sparkplug primary-host/birth readiness, then retry.",
  );
}
