import type { FloorFeed } from "../../runtime/feed";
import { type AssetStatus, assetStatus } from "../../runtime/status";
import type { BackupIds } from "./assets";

export function backupStatus(feed: FloorFeed, ids: BackupIds) {
  const sets = new Set([ids.genA, ids.genB, ids.genC]);
  return (id: string): AssetStatus => {
    if (id === ids.switchgear) {
      if (feed.num(id, "grid_closed")) return ["grid", "g"];
      if (feed.num(id, "island_closed")) return ["island", "a"];
      return ["open", "r"];
    }
    if (sets.has(id) && !feed.faults(id).length) {
      if (feed.num(id, "running")) return ["running", "g"];
      return feed.num(id, "run_seconds") > 0 ? ["starting", "a"] : ["stopped", ""];
    }
    return assetStatus(feed, id, "availability");
  };
}

export function startAir(feed: FloorFeed, ids: BackupIds) {
  const branches = new Map([
    ["air:main", [ids.genA, ids.genB, ids.genC]],
    ["air:bc", [ids.genB, ids.genC]],
    ["air:a", [ids.genA]],
    ["air:b", [ids.genB]],
    ["air:c", [ids.genC]],
  ]);
  return (id: string): number => {
    if (id === "air:charge")
      return feed.num(ids.receiver, "supply_flow") / feed.param(ids.compressor, "rated_cfm", 60);
    const demand =
      branches.get(id)?.reduce((sum, set) => sum + feed.num(set, "air_demand_cfm"), 0) ?? 0;
    return demand / feed.param(ids.receiver, "rated_flow_cfm", 1000);
  };
}
