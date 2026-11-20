export const MIN_TESTED_LITMUS_EDGE_VERSION = "4.0.10";

interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

function parseVersion(value: string): ParsedVersion | undefined {
  const match = value.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) return undefined;
  const [, major, minor, patch] = match;
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
  };
}

function compareVersions(a: string, b: string): number | undefined {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return undefined;
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

export function extractLitmusEdgeVersion(data: unknown): string | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const version = (data as Record<string, unknown>)["firmwareVersion"];
  return typeof version === "string" && version.length > 0 ? version : undefined;
}

export function litmusEdgeVersionWarning(version: string | undefined): string | undefined {
  if (!version) return undefined;
  const comparison = compareVersions(version, MIN_TESTED_LITMUS_EDGE_VERSION);
  if (comparison === undefined || comparison >= 0) return undefined;
  return `Integration may not work as expected. Minimum tested Litmus Edge version: v${MIN_TESTED_LITMUS_EDGE_VERSION}.`;
}
