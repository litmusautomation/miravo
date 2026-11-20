import type { SeededRNG } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";

/** Preserve utility streams, but station identity cannot depend on spawn order. */
export function forkAssetRng(rng: SeededRNG, id: string, station: boolean): SeededRNG {
  if (!station) return rng.fork(id);
  if (!rng.forkStable)
    throw new MiravoError(
      "Station RNG must support identity-stable forks.",
      "Use createSeededRNG(seed) for the asset runtime RNG.",
    );
  return rng.forkStable(id);
}
