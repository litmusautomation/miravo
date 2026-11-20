import { MIN_TICK_INTERVAL_MS, type ProtocolName, ProtocolScopeSchema } from "@miravo/shared";
import { MAX_EVENTS_LIMIT } from "@miravo/shared/admin";
import { InvalidArgumentError } from "commander";

const MAX_DURATION_MS = 3_600_000;

function parseStrictUnsignedInteger(value: string, label: string): number {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new InvalidArgumentError(`Expected ${label}, got "${value}".`);
  }

  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new InvalidArgumentError(`Expected ${label}, got "${value}".`);
  }
  return n;
}

/** Parse a string as a positive integer (> 0). */
export function parsePositiveInt(value: string): number {
  const n = parseStrictUnsignedInteger(value, "a positive integer");
  if (n <= 0) {
    throw new InvalidArgumentError(`Expected a positive integer, got "${value}".`);
  }
  return n;
}

/** Parse `miravo logs --tail`: a whole number from 1 to the admin events page limit. */
export function parseLogTail(value: string): number {
  const n = parseStrictUnsignedInteger(value, `a number from 1 to ${MAX_EVENTS_LIMIT}`);
  if (n < 1 || n > MAX_EVENTS_LIMIT) {
    throw new InvalidArgumentError(
      `Expected a number from 1 to ${MAX_EVENTS_LIMIT}, got "${value}".`,
    );
  }
  return n;
}

/** Parse a string as a non-negative integer (>= 0). Useful for seeds. */
export function parseNonNegativeInt(value: string): number {
  const n = parseStrictUnsignedInteger(value, "a non-negative integer");
  if (n < 0) {
    throw new InvalidArgumentError(`Expected a non-negative integer, got "${value}".`);
  }
  return n;
}

/** Parse a string as a positive float (> 0). */
export function parsePositiveFloat(value: string): number {
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(n) || n <= 0) {
    throw new InvalidArgumentError(`Expected a positive number, got "${value}".`);
  }
  return n;
}

/** Parse a finite number (negatives and decimals allowed), the only value `setParameter` accepts. */
export function parseFiniteNumber(value: string): number {
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(n)) {
    throw new InvalidArgumentError(
      `Expected a finite number, got "${value}". Parameters set at runtime are numeric (float or int).`,
    );
  }
  return n;
}

const MAX_SPEED_MULTIPLIER = 1000;

/** Parse a time multiplier: > 0 and ≤ 1000 (engine limit). */
export function parseSpeed(value: string): number {
  const trimmed = value.trim();
  const n = Number(trimmed);
  if (trimmed.length === 0 || !Number.isFinite(n) || n <= 0 || n > MAX_SPEED_MULTIPLIER) {
    throw new InvalidArgumentError(
      `Expected a number above 0 and up to ${MAX_SPEED_MULTIPLIER}, got "${value}".`,
    );
  }
  return n;
}

const DURATION_UNIT_SECONDS = new Map([
  ["s", 1],
  ["m", 60],
  ["h", 3_600],
  ["d", 86_400],
]);

/** Parse a simulated duration (`90s`, `15m`, `8h`, `7d`, or plain seconds) into seconds. */
export function parseSimDuration(value: string): number {
  const match = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(value.trim());
  const seconds = match ? Number(match[1]) * (DURATION_UNIT_SECONDS.get(match[2] ?? "") ?? 1) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError(
      `Expected a positive duration like 90s, 15m, 8h, 7d or plain seconds, got "${value}".`,
    );
  }
  return seconds;
}

/** Format seconds with the largest unit that divides evenly (28800 → "8h"). */
export function formatSimDuration(seconds: number): string {
  for (const [unit, size] of [...DURATION_UNIT_SECONDS].reverse()) {
    if (seconds % size === 0) return `${seconds / size}${unit}`;
  }
  return `${seconds}s`;
}

/** Parse a string as a valid network port (1–65535). */
export function parsePort(value: string): number {
  const n = parseStrictUnsignedInteger(value, "a port number (1–65535)");
  if (n < 1 || n > 65_535) {
    throw new InvalidArgumentError(`Expected a port number (1–65535), got "${value}".`);
  }
  return n;
}

/** Parse a string as a positive millisecond duration up to 1 hour. */
export function parseDurationMs(value: string): number {
  const n = parseStrictUnsignedInteger(value, `a duration in milliseconds (1–${MAX_DURATION_MS})`);
  if (n < 1 || n > MAX_DURATION_MS) {
    throw new InvalidArgumentError(
      `Expected a duration in milliseconds (1–${MAX_DURATION_MS}), got "${value}".`,
    );
  }
  return n;
}

/** Parse `miravo start --tick`: milliseconds from the scheduler minimum up to 1 hour. */
export function parseTickMs(value: string): number {
  const n = parseDurationMs(value);
  if (n < MIN_TICK_INTERVAL_MS) {
    throw new InvalidArgumentError(
      `Expected at least ${MIN_TICK_INTERVAL_MS} ms, got "${value}". Use --tick ${MIN_TICK_INTERVAL_MS} or higher.`,
    );
  }
  return n;
}

const MAX_TIMEOUT_SECONDS = 3_600;

/**
 * Parse a string as a timeout in seconds and return milliseconds.
 * Accepts positive numbers (integers or decimals). The result is rounded to
 * the nearest millisecond.
 */
export function parseTimeoutSeconds(value: string): number {
  const n = parsePositiveFloat(value);
  if (n > MAX_TIMEOUT_SECONDS) {
    throw new InvalidArgumentError(
      `Expected a timeout in seconds (max ${MAX_TIMEOUT_SECONDS}), got "${value}".`,
    );
  }
  return Math.round(n * 1_000);
}

/** Parse comma-separated protocol names. */
export function parseProtocolScopeList(value: string): ProtocolName[] {
  const protocols = value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const parsed = ProtocolScopeSchema.safeParse(protocols);
  if (!parsed.success) {
    throw new InvalidArgumentError("Expected protocols: mqtt, opcua, modbus, sparkplug, s7.");
  }

  return [...new Set(parsed.data)];
}
