import type { StatusPillTone } from "@/components/console-panel";

import type { Lamp } from "../runtime";

export const LAMP_TONE: Readonly<Record<Lamp, StatusPillTone>> = {
  g: "live",
  a: "idle",
  r: "fault",
  "": "off",
};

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

const STOPPED = new Set(["stopped", "down_planned", "off_shift"]);

function isStoppedState(state: string | undefined): boolean {
  return state !== undefined && STOPPED.has(state.replace(/ /g, "_"));
}

function stateLabel(state: string | undefined): string {
  return state ? state.replace(/_/g, " ") : "–";
}

export { isStoppedState, stateLabel, stateTone };
