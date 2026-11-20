import type { AssetSummary } from "@/stores/engine-store";

type AssetHealth = "healthy" | "faulted" | "quarantined";

interface AssetGroup {
  readonly model: string;
  readonly ids: readonly string[];
  readonly health: AssetHealth;
}

function assetHealth(asset: Pick<AssetSummary, "activeFaults" | "isQuarantined">): AssetHealth {
  if (asset.isQuarantined) return "quarantined";
  return asset.activeFaults.length > 0 ? "faulted" : "healthy";
}

export type { AssetGroup, AssetHealth };
export { assetHealth };
