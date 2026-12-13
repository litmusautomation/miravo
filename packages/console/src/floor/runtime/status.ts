import type { AssetControls } from "@miravo/shared";
import type { FloorFeed } from "./feed";

export type Lamp = "g" | "a" | "r" | "";

type StatusBasis = "availability" | "run_command";

/** `quality` lists active scrap- or derate-only faults on a station that keeps its real state. */
export type AssetStatus = readonly [label: string, lamp: Lamp, quality?: readonly string[]];

function stationLamp(state: string): Lamp {
  if (state === "off_shift") return "";
  if (state === "running") return "g";
  if (state === "down" || state === "fault" || state === "failed") return "r";
  return "a";
}

type FaultControls = AssetControls["faults"];

/**
 * An asset's declared faults with their production effects: from the runtime snapshot the store
 * holds from the moment the socket connects, else from the asset's queried detail.
 */
export function faultControlsOf(
  id: string,
  snapshot: readonly { readonly id: string; readonly controls: AssetControls }[],
  queried: FaultControls | undefined,
): FaultControls | undefined {
  return snapshot.find((d) => d.id === id)?.controls.faults ?? queried;
}

/** Active faults whose production effect is only scrap or derate. */
export function qualityFaultsOf(
  active: readonly string[],
  faults: FaultControls | undefined,
): readonly string[] {
  return active.filter((name) => {
    const effect = faults?.find((f) => f.name === name)?.productionEffect;
    return typeof effect === "object";
  });
}

export function stationStatus(
  state: string,
  faults: readonly string[],
  quality: readonly string[],
): AssetStatus {
  const [label, lamp]: AssetStatus =
    faults.length > quality.length ? ["fault", "r"] : [state, stationLamp(state)];
  return quality.length ? [label, lamp, quality] : [label, lamp];
}

export function assetStatus(feed: FloorFeed, id: string, basis: StatusBasis): AssetStatus {
  const faults = feed.faults(id);
  const station = feed.station(id);
  if (station) return stationStatus(station.state, faults, feed.qualityFaults(id));
  if (faults.length) return ["fault", "r"];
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

export function qualityWarning(feed: FloorFeed, id: string, basis: StatusBasis): boolean {
  return assetStatus(feed, id, basis)[2] !== undefined;
}
