import type { AdapterHealthSnapshot, AdapterMetrics } from "@miravo/shared";
import { colors, stripAnsi } from "consola/utils";

interface TableRow {
  readonly [key: string]: string;
}

/** Dim separator used between values on a single summary line. */
export const sep = colors.dim(" \u00B7 ");

/**
 * Format a list of objects as a column-aligned table.
 * Column widths are auto-calculated from header labels and cell values.
 * Each line is indented with a consistent prefix for clean CLI output.
 *
 * @param headers - Column definitions: `{ key: "Display Label" }`.
 * @param rows - Data rows with string values keyed by header keys.
 * @returns Multi-line string ready for console output.
 */
export function formatTable(
  headers: Readonly<Record<string, string>>,
  rows: readonly TableRow[],
): string {
  const keys = Object.keys(headers);
  const gap = 3;
  const indent = "    ";

  const widths = new Map<string, number>();
  for (const key of keys) {
    const headerLabel = headers[key];
    if (headerLabel === undefined) continue;
    let maxWidth = stripAnsi(headerLabel).length;
    for (const row of rows) {
      const value = row[key];
      if (value !== undefined) {
        const visible = stripAnsi(value).length;
        if (visible > maxWidth) {
          maxWidth = visible;
        }
      }
    }
    widths.set(key, maxWidth);
  }

  const headerLine = keys
    .map((key) => {
      const label = headers[key] ?? key;
      const target = widths.get(key) ?? stripAnsi(label).length;
      return label + " ".repeat(Math.max(0, target - stripAnsi(label).length));
    })
    .join(" ".repeat(gap));

  const dataLines = rows.map((row) =>
    keys
      .map((key) => {
        const value = row[key] ?? "";
        const target = widths.get(key) ?? stripAnsi(value).length;
        return value + " ".repeat(Math.max(0, target - stripAnsi(value).length));
      })
      .join(" ".repeat(gap)),
  );

  return [headerLine, ...dataLines].map((line) => `${indent}${line}`).join("\n");
}

/**
 * Format key-value pairs as aligned output.
 * Keys are right-padded to the width of the longest key.
 *
 * @example
 * formatKeyValue([["Template", "plant.miravo.yaml"], ["Seed", "42"]])
 * // "  Template:  plant.miravo.yaml\n  Seed:       42"
 */
export function formatKeyValue(entries: ReadonlyArray<readonly [string, string]>): string {
  if (entries.length === 0) return "";

  const maxKeyWidth = Math.max(...entries.map(([key]) => stripAnsi(key).length));

  return entries
    .map(([key, value]) => {
      const keyWithColon = `${key}:`;
      const visibleLen = stripAnsi(keyWithColon).length;
      const padded = keyWithColon + " ".repeat(Math.max(0, maxKeyWidth + 2 - visibleLen));
      return `    ${padded} ${value}`;
    })
    .join("\n");
}

/**
 * Format a number with locale-aware comma separators.
 * Used for tick counts, message counts, etc.
 */
export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/**
 * Format milliseconds as a human-readable duration string.
 * Examples: "0s", "1.2s", "5m 23s", "1h 2m 15s"
 */
export function formatDuration(ms: number): string {
  if (ms < 1_000) return `${ms.toFixed(0)}ms`;

  const totalSeconds = Math.floor(ms / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);

  return parts.join(" ");
}

/**
 * Format the health suffix for an adapter line in pretty/plain CLI output.
 * Returns a string like: " · State: healthy" or " · Pending: 18,420 · State: saturated"
 */
export function formatHealthSuffix(metrics: AdapterMetrics, sep: string): string {
  const health = metrics.health;
  if (!health) return "";

  let suffix = "";

  if (health.pendingWorkCount > 0) {
    suffix += `${sep}Pending: ${colors.yellow(formatCount(health.pendingWorkCount))}`;
  }

  suffix += `${sep}State: ${healthStateColor(health.state)}`;

  return suffix;
}

/**
 * Compact "who is reading" summary from adapter client metrics, e.g. "2 sessions" or
 * "3 clients, 1,204 reads". Empty when the adapter reports none (external MQTT).
 */
export function formatClientsSummary(adapterName: string, metrics: AdapterMetrics): string {
  const clients = metrics.clients;
  if (!clients) return "";
  const noun = adapterName === "opcua" ? "session" : "client";
  const parts = [`${formatCount(clients.active)} ${noun}${clients.active === 1 ? "" : "s"}`];
  if (clients.reads !== undefined) parts.push(`${formatCount(clients.reads)} reads`);
  if (clients.writes) parts.push(`${formatCount(clients.writes)} writes`);
  return parts.join(", ");
}

function healthStateColor(state: AdapterHealthSnapshot["state"]): string {
  switch (state) {
    case "healthy":
      return colors.green(state);
    case "busy":
      return colors.yellow(state);
    case "saturated":
      return colors.red(state);
  }
}

/**
 * Compute average throughput over the entire run.
 * Returns null when there's no meaningful data (zero uptime or zero messages).
 */
export function computeAverageThroughput(totalMessages: number, uptimeMs: number): number | null {
  if (uptimeMs <= 0 || totalMessages === 0) return null;
  return Math.round(totalMessages / (uptimeMs / 1_000));
}
