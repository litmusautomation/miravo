import { STANDALONE_TEMPLATE_ID } from "./le-markers.ts";

interface CleanupScopeOptions {
  readonly miravoId: string;
  readonly allInstances: boolean;
  readonly templateId: string;
  readonly assetId?: string | undefined;
  readonly allManaged: boolean;
  readonly filters: {
    readonly area?: string | undefined;
    readonly line?: string | undefined;
    readonly asset?: string | undefined;
  };
}

interface ScopeMarkers {
  readonly miravoId: string;
  readonly templateId: string;
  readonly assetId?: string | undefined;
  readonly unsPath: string;
}

function ownedByInstance(
  markers: Pick<ScopeMarkers, "miravoId">,
  opts: Pick<CleanupScopeOptions, "miravoId" | "allInstances">,
): boolean {
  return opts.allInstances || markers.miravoId === opts.miravoId;
}

function ownedByCleanup(markers: ScopeMarkers, opts: CleanupScopeOptions): boolean {
  if (opts.allManaged) return true;
  if (!ownedByInstance(markers, opts)) return false;
  if (opts.assetId !== undefined) {
    return markers.assetId === opts.assetId && markers.templateId === STANDALONE_TEMPLATE_ID;
  }
  return markers.templateId === opts.templateId;
}

function isStandaloneModelOf(
  markers: Pick<ScopeMarkers, "miravoId" | "templateId"> | undefined,
  opts: Pick<CleanupScopeOptions, "miravoId" | "allInstances">,
): boolean {
  return (
    markers !== undefined &&
    ownedByInstance(markers, opts) &&
    markers.templateId === STANDALONE_TEMPLATE_ID
  );
}

function matchesCleanupFilters(
  markers: Pick<ScopeMarkers, "assetId" | "unsPath"> | undefined,
  filters: CleanupScopeOptions["filters"],
): boolean {
  if (!filters.asset && !filters.area && !filters.line) return true;
  if (!markers) return false;
  if (filters.asset && markers.assetId !== filters.asset) return false;
  const { area, line } = extractAreaLineFromUnsPath(markers.unsPath);
  if (filters.area && area !== filters.area) return false;
  if (filters.line && line !== filters.line) return false;
  return true;
}

function extractAreaLineFromUnsPath(unsPath: string): {
  readonly area?: string | undefined;
  readonly line?: string | undefined;
} {
  const segments = unsPath.split("/").filter((segment) => segment.length > 0);
  if (segments.length >= 3) {
    return {
      area: segments.at(-3),
      line: segments.at(-2),
    };
  }
  return {
    area: segments[0],
    line: segments[1],
  };
}

export type { CleanupScopeOptions };
export { isStandaloneModelOf, matchesCleanupFilters, ownedByCleanup };
