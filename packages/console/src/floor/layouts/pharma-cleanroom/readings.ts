import type { FloorFeed } from "../../runtime/feed";
import { type AssetStatus, assetStatus } from "../../runtime/status";
import type { PharmaIds } from "./assets";

export function pharmaStatus(feed: FloorFeed, id: string): AssetStatus {
  const status = assetStatus(feed, id, "availability");
  return status[1] !== "r" && feed.num(id, "excursion_active") ? ["excursion", "r"] : status;
}

export function chilledWater(
  feed: FloorFeed,
  ids: Pick<PharmaIds, "pumpA" | "pumpB">,
  flowPu: (id: string) => number,
) {
  const pump = (id: string): number => (feed.num(id, "running") ? flowPu(id) : 0);
  const plant = (): number => pump(ids.pumpA) + pump(ids.pumpB);
  const through = (id: string): number => (feed.num(id, "flow_proven") ? plant() : 0);
  return { pump, plant, through };
}
