import { type AssetStatus, stationStatus } from "../../runtime/status";

const UNKNOWN: AssetStatus = ["unknown", ""];

function flag(value: string | number | boolean | undefined) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return undefined;
}

export function equipmentStatus(input: {
  readonly station: string | undefined;
  readonly faults: readonly string[];
  readonly quality: readonly string[];
  readonly generator: boolean;
  readonly member: (name: string) => string | number | boolean | undefined;
}): AssetStatus {
  const { station, faults, quality, generator, member } = input;
  if (station) return stationStatus(station, faults, quality);
  if (faults.length) return ["fault", "r"];
  if (generator) {
    const running = flag(member("running"));
    if (running) return ["running", "g"];
    if (running === undefined) return UNKNOWN;
    const available = flag(member("available"));
    if (available === undefined) return UNKNOWN;
    if (!available) return ["stopped", ""];
    const request = flag(member("start_request") ?? member("run_command"));
    if (request === undefined) return UNKNOWN;
    return request ? ["starting", "a"] : ["standby", ""];
  }
  switch (member("availability_state")) {
    case "running":
      return ["running", "g"];
    case "stopped":
      return ["stopped", ""];
    case "faulted":
      return ["faulted", "r"];
    default:
      return UNKNOWN;
  }
}

export function detroitKpis(statuses: readonly AssetStatus[]) {
  const counts = { Running: 0, Waiting: 0, Stopped: 0, Standby: 0, Faulted: 0, Unknown: 0 };
  for (const [state, lamp] of statuses) {
    if (lamp === "r") counts.Faulted++;
    else if (state === "running") counts.Running++;
    else if (state === "standby") counts.Standby++;
    else if (["starved", "blocked", "idle", "starting"].includes(state)) counts.Waiting++;
    else if (["down_unplanned", "down_planned", "off_shift", "stopped"].includes(state))
      counts.Stopped++;
    else counts.Unknown++;
  }
  return Object.entries(counts)
    .filter(([label, count]) => label !== "Unknown" || count > 0)
    .map(([label, count]) => ({ label, value: String(count) }));
}
