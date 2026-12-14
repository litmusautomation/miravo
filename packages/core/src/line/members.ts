import type { MemberDefinition, PlantStage } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import {
  destinationMembers,
  HOLD_MEMBERS,
  LOT_MEMBERS,
  RELEASE_MEMBERS,
  SERIAL_MEMBERS,
  TRAILER_MEMBERS,
} from "./lot-members.ts";
import { definition } from "./member-definition.ts";
import { INSPECTION_MEMBERS } from "./plant-flow-inspection.ts";
import { CYCLE_MEMBERS, STOCK_MEMBERS } from "./plant-flow-progress.ts";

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

function inject(
  defs: ReadonlyMap<string, MemberDefinition>,
  injected: readonly ReadonlyMap<string, MemberDefinition>[],
): ReadonlyMap<string, MemberDefinition> {
  for (const group of injected)
    for (const name of group.keys()) {
      if (defs.has(name))
        throw new MiravoError(
          `Station model already declares '${name}'.`,
          `Remove '${name}' from the model; production members are injected by the line layer.`,
        );
    }
  return new Map([...defs, ...injected.flatMap((group) => [...group])]);
}

export function stationMemberDefs(
  defs: ReadonlyMap<string, MemberDefinition>,
): ReadonlyMap<string, MemberDefinition> {
  return inject(defs, [PRODUCTION_MEMBERS]);
}

/** Member groups a plant-flow stage publishes: production, lot, hold rooms, release stages. */
function plantMemberGroups(
  stage: PlantStage,
  tracked: boolean,
): readonly ReadonlyMap<string, MemberDefinition>[] {
  return [
    PRODUCTION_MEMBERS,
    LOT_MEMBERS,
    ...(tracked ? [SERIAL_MEMBERS] : []),
    ...(stage.mode === "batch" && stage.stock ? [STOCK_MEMBERS] : []),
    ...(stage.mode === "batch" && stage.inspection ? [INSPECTION_MEMBERS] : []),
    ...(stage.mode === "hold" ? [HOLD_MEMBERS] : [CYCLE_MEMBERS]),
    ...(stage.release ? [RELEASE_MEMBERS] : []),
    ...(stage.mode === "rate" && stage.trailer
      ? [
          TRAILER_MEMBERS,
          ...(stage.trailer.destinations
            ? [destinationMembers(stage.trailer.destinations.map((d) => d.id))]
            : []),
        ]
      : []),
  ];
}

export function plantStationMemberDefs(
  defs: ReadonlyMap<string, MemberDefinition>,
  stage: PlantStage,
  tracked = false,
): ReadonlyMap<string, MemberDefinition> {
  return inject(defs, plantMemberGroups(stage, tracked));
}

export function plantMemberNames(stage: PlantStage, tracked: boolean): ReadonlySet<string> {
  return new Set(plantMemberGroups(stage, tracked).flatMap((group) => [...group.keys()]));
}
