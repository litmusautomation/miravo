import type { StationState } from "./members.ts";

export function resolveState(input: {
  readonly scheduled: boolean;
  readonly planned: string;
  readonly fault: string;
  readonly blocked: boolean;
  readonly starved: boolean;
}): { state: StationState; reason: string } {
  if (!input.scheduled) return { state: "off_shift", reason: "off_shift" };
  if (input.planned) return { state: "down_planned", reason: input.planned };
  if (input.fault) return { state: "down_unplanned", reason: input.fault };
  if (input.blocked) return { state: "blocked", reason: "blocked" };
  if (input.starved) return { state: "starved", reason: "starved" };
  return { state: "running", reason: "" };
}
