import type { FloorFeed } from "./feed";

export type Lamp = "g" | "a" | "r" | "";

export type StatusBasis = "availability" | "run_command";

export type AssetStatus = readonly [label: string, lamp: Lamp];

function stationLamp(state: string): Lamp {
  if (state === "off_shift") return "";
  if (state === "running") return "g";
  if (state === "down" || state === "fault" || state === "failed") return "r";
  return "a";
}

export function assetStatus(feed: FloorFeed, id: string, basis: StatusBasis): AssetStatus {
  if (feed.faults(id).length) return ["fault", "r"];
  const station = feed.station(id);
  if (station) return [station.state, stationLamp(station.state)];
  if (basis === "availability") {
    const state = feed.text(id, "availability_state");
    if (state !== undefined)
      return [state, state === "stopped" ? "" : state === "faulted" ? "r" : "g"];
  }
  return feed.num(id, "run_command", 1) === 0 ? ["stopped", ""] : ["running", "g"];
}

export function lampOf(feed: FloorFeed, id: string, basis: StatusBasis): Lamp {
  return assetStatus(feed, id, basis)[1];
}
