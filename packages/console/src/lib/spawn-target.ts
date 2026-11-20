import { parseGeneratedAssetName } from "@miravo/shared";

function resolveSpawnTarget(raw: string): { assetName?: string; assetPrefix?: string } {
  const value = raw.trim();
  if (value === "") return {};
  return parseGeneratedAssetName(value) === null ? { assetPrefix: value } : { assetName: value };
}

/**
 * The dry-run IDs Spawn may act on: only from a settled, successful preview that is not
 * refetching. TanStack keeps `isSuccess` and the old data during a background refetch (after an
 * asset is added or removed), so those IDs may be stale.
 */
function readyPreviewIds(preview: {
  readonly settled: boolean;
  readonly isSuccess: boolean;
  readonly isFetching: boolean;
  readonly data: readonly string[] | undefined;
}): readonly string[] | null {
  return preview.settled && preview.isSuccess && !preview.isFetching
    ? (preview.data ?? null)
    : null;
}

export { readyPreviewIds, resolveSpawnTarget };
