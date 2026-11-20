import type { StatusPillTone } from "@/components/console-panel";

const PLANNED = new Set(["off_shift", "down_planned", "stopped", "idle", "steady"]);
const FAILED = new Set(["down", "fault", "failed"]);

function stateTone(state: string | undefined, faulted: boolean): StatusPillTone {
  if (faulted) return "fault";
  if (!state) return "off";
  if (state === "running" || state === "filling") return "live";
  if (FAILED.has(state)) return "fault";
  if (PLANNED.has(state)) return "off";
  return "idle";
}

function stateLabel(state: string | undefined): string {
  return state ? state.replace(/_/g, " ") : "–";
}

export { stateLabel, stateTone };
