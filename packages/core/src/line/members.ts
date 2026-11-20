import type { MemberDataType, MemberDefinition } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";

export const STATES = [
  "running",
  "idle",
  "starved",
  "blocked",
  "down_planned",
  "down_unplanned",
  "off_shift",
] as const;
export type StationState = (typeof STATES)[number];
function definition(dataType: MemberDataType): MemberDefinition {
  return { kind: "variable", dataType, access: "read", unit: undefined, euRange: undefined };
}
export const PRODUCTION_MEMBERS: ReadonlyMap<string, MemberDefinition> = new Map<
  string,
  MemberDefinition
>([
  ["state", definition("UInt16")],
  ...["state_label", "stop_reason"].map((name) => [name, definition("String")] as const),
  ...["good_count", "scrap_count"].map((name) => [name, definition("UInt32")] as const),
  ...[
    "ideal_cycle_time",
    "actual_cycle_time",
    ...STATES.map((s) => `time_${s}_s`),
    "scheduled_time_s",
  ].map((name) => [name, definition("Double")] as const),
  ["run_id", definition("String")],
]);

export function stationMemberDefs(
  defs: ReadonlyMap<string, MemberDefinition>,
): ReadonlyMap<string, MemberDefinition> {
  for (const name of PRODUCTION_MEMBERS.keys()) {
    if (defs.has(name))
      throw new MiravoError(
        `Station model already declares '${name}'.`,
        `Remove '${name}' from the model; production members are injected by the line layer.`,
      );
  }
  return new Map([...defs, ...PRODUCTION_MEMBERS]);
}
