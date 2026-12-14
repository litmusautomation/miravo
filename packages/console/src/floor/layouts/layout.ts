import type { EngineStateSnapshot } from "@miravo/shared";
import type { ComponentType } from "react";
import type { Flow, PipeJoint } from "../geometry/pipes";
import type { Kit } from "../kit/kit";
import type { AssetStatus, Compose } from "../runtime";

export type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];
type AssetSummary = EngineStateSnapshot["assets"][number];

export function ownedLine(
  lines: readonly LineSummary[] | undefined,
  owned: ReadonlySet<string>,
): LineSummary | undefined {
  return lines?.find((l) => l.stations.some((st) => owned.has(st.id)));
}

interface FloorLayout<Ids> {
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly kit: Kit;
  readonly flows: readonly Flow[];
  readonly joints: readonly PipeJoint[];
  readonly Scene: ComponentType<{ readonly ids: Ids }>;
  readonly compose: Compose<Ids>;
}

type FloorThingKind = "station" | "utility";

interface FloorThing {
  readonly key: string;
  readonly name: string;
  readonly kind: FloorThingKind;
  readonly assetId: string;
  readonly area?: string;
}

interface ResolveInput {
  readonly template: { readonly assetIds: readonly string[] };
  readonly assets: readonly (Pick<AssetSummary, "id" | "model"> &
    Partial<Pick<AssetSummary, "browsePath">>)[];
  readonly line: LineSummary | undefined;
}

type Resolution<Ids> =
  | { readonly status: "pending" }
  | { readonly status: "mismatch" }
  | { readonly status: "ready"; readonly ids: Ids };

interface OverviewProps {
  readonly things: readonly FloorThing[];
  readonly status: (key: string) => AssetStatus;
  readonly onSelect: (key: string) => void;
}

interface FloorEntry<Ids> {
  readonly layout: FloorLayout<Ids>;
  readonly resolve: (input: ResolveInput) => Resolution<Ids>;
  readonly things: (ids: Ids) => readonly FloorThing[];
  readonly caption: string;
  readonly mismatch: string;
  readonly Overview?: ComponentType<OverviewProps>;
  readonly Presenter?: ComponentType<{ readonly operator: string }>;
  readonly tab?: string;
}

type AnyFloorEntry = FloorEntry<object>;

function defineFloor<Ids extends object>(entry: FloorEntry<Ids>): AnyFloorEntry {
  return entry as unknown as AnyFloorEntry;
}

export type { AnyFloorEntry, FloorLayout, FloorThing, FloorThingKind, Resolution, ResolveInput };
export { defineFloor };
