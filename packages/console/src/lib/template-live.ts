import type { AssetDetailSnapshot, ModelSchema } from "@miravo/shared";
import { detroitKpis, equipmentStatus } from "@/floor/layouts/acme-detroit/status";
import { hasFloor } from "@/floor/layouts/registry";
import { type AssetStatus, qualityFaultsOf } from "@/floor/runtime/status";
import { isStoppedState, LAMP_TONE, stateLabel, stateTone } from "@/floor/ui/state-tone";
import type { AssetSummary, LineSummary } from "@/stores/engine-store";
import { formatAssetName, formatSlugOrSegmentDisplay } from "./format";
import { headlineReadings } from "./headline-readings";

type MemberValues = ReadonlyMap<
  string,
  ReadonlyMap<string, { readonly value: number | string | boolean }>
>;
type Tone = ReturnType<typeof stateTone>;

interface LiveRow {
  readonly id: string;
  readonly name: string;
  readonly tone: Tone;
  readonly state: string;
  readonly reading: string | null;
}

interface LiveArea {
  readonly id: string;
  readonly name: string;
  readonly rows: readonly LiveRow[];
}

interface LiveKpi {
  readonly label: string;
  readonly value: string;
}

interface TemplateLive {
  readonly floor: boolean;
  readonly kpis: readonly LiveKpi[];
  readonly areas: readonly LiveArea[];
}

interface TemplateLiveInput {
  readonly templateId?: string;
  readonly assetDetails?: readonly Pick<AssetDetailSnapshot, "id" | "controls">[];
  readonly assetIds: readonly string[];
  readonly assets: readonly Pick<AssetSummary, "id" | "model" | "browsePath" | "activeFaults">[];
  readonly lines: readonly LineSummary[];
  readonly memberValues: MemberValues;
  readonly names?: ReadonlyMap<string, string>;
  readonly schemas: ReadonlyMap<string, ModelSchema>;
}

const OTHER = "Other assets";

function formatReading(value: number, unit: string): string {
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${unit}`;
}

/** The raw area id of an asset (assets group by it), or undefined outside any area. */
function areaOf(browsePath: readonly string[]): string | undefined {
  return browsePath.length >= 3 ? browsePath.at(-3) : undefined;
}

/**
 * The store's member map only holds members that changed since the snapshot, so a value that has
 * held steady (a compressor parked at `stopped`) is only in the snapshot's asset details.
 */
function withSnapshotValues(
  memberValues: MemberValues,
  details: readonly Pick<AssetDetailSnapshot, "id" | "members">[],
): MemberValues {
  const merged = new Map<string, Map<string, { readonly value: number | string | boolean }>>();
  for (const d of details)
    merged.set(d.id, new Map(d.members.map((m) => [m.name, { value: m.value }])));
  for (const [id, members] of memberValues) {
    const target = merged.get(id) ?? new Map();
    for (const [name, v] of members) target.set(name, v);
    merged.set(id, target);
  }
  return merged;
}

function summarizeTemplateLive(input: TemplateLiveInput): TemplateLive {
  const ids = new Set(input.assetIds);
  const stations = new Map(
    input.lines.flatMap((l) =>
      l.stations.filter((s) => ids.has(s.id)).map((s) => [s.id, s] as const),
    ),
  );
  const mine = input.assets.filter((a) => ids.has(a.id));

  const floor = input.templateId !== undefined && hasFloor(input.templateId, input.assetIds, input);
  const detroit: AssetStatus[] | null = floor && input.templateId === "acme-detroit" ? [] : null;
  const areas = new Map<string | undefined, LiveRow[]>();
  for (const asset of mine) {
    const members = input.memberValues.get(asset.id);
    const station = stations.get(asset.id);
    let state: string;
    let tone: Tone;
    if (detroit) {
      const controls = input.assetDetails?.find((d) => d.id === asset.id)?.controls;
      const status = equipmentStatus({
        station: station?.state,
        faults: asset.activeFaults,
        quality: qualityFaultsOf(asset.activeFaults, controls?.faults),
        generator: asset.model === "standby-generator" || asset.model === "diesel-generator",
        member: (name) => members?.get(name)?.value,
      });
      detroit.push(status);
      state = status[0];
      if (status[2]) state += ` · ${status[2].map(stateLabel).join(", ")}`;
      tone = LAMP_TONE[status[1]];
    } else {
      const faulted = asset.activeFaults.length > 0;
      const availability = members?.get("availability_state")?.value;
      const command = members?.get("run_command")?.value;
      state = station?.state ?? "running";
      if (faulted) state = "fault";
      else if (!station && typeof availability === "string") state = availability;
      else if (!station && command !== undefined && Number(command) === 0) state = "stopped";
      tone = stateTone(state, faulted || state === "faulted");
    }
    const headline = headlineReadings(input.schemas.get(asset.model), 1)[0];
    const raw = headline ? members?.get(headline.member)?.value : undefined;
    const row: LiveRow = {
      id: asset.id,
      name: input.names?.get(asset.id) ?? formatAssetName(asset.browsePath.at(-1) ?? asset.id),
      tone,
      state: stateLabel(state),
      reading: headline && typeof raw === "number" ? formatReading(raw, headline.unit) : null,
    };
    const key = areaOf(asset.browsePath);
    areas.set(key, [...(areas.get(key) ?? []), row]);
  }

  const rows = [...areas.values()].flat();
  const faulted = rows.filter((r) => r.tone === "fault").length;
  const lines = input.lines.filter((l) => l.stations.some((s) => stations.has(s.id)));
  const stopped = rows.filter((r) => isStoppedState(r.state)).length;
  const shipped = lines.reduce((n, l) => n + (l.stations.at(-1)?.good ?? 0), 0);
  let kpis: LiveKpi[];
  if (detroit) {
    kpis = detroitKpis(detroit);
    if (lines.length) kpis.push({ label: "Shipped", value: String(shipped) });
  } else if (
    lines.some((l) => l.stations.some((s) => input.memberValues.get(s.id)?.has("lot_id")))
  ) {
    kpis = [
      { label: "Shipped", value: String(shipped) },
      { label: "Stopped", value: String(stopped) },
      { label: "Faulted", value: String(faulted) },
    ];
  } else if (lines.length > 0) {
    const scrap = lines.reduce((n, l) => n + l.stations.reduce((s, st) => s + st.scrap, 0), 0);
    kpis = [
      { label: "Shipped", value: String(shipped) },
      {
        label: "Yield",
        value: shipped + scrap > 0 ? `${((shipped / (shipped + scrap)) * 100).toFixed(1)}%` : "–",
      },
      { label: "Faulted", value: String(faulted) },
    ];
  } else {
    kpis = [
      { label: "Online", value: String(rows.length - faulted - stopped) },
      { label: "Stopped", value: String(stopped) },
      { label: "Faulted", value: String(faulted) },
    ];
  }
  return {
    floor,
    kpis,
    areas: [...areas].map(([id, r]) => ({
      id: id ?? "",
      name: id === undefined ? OTHER : formatSlugOrSegmentDisplay(id),
      rows: r,
    })),
  };
}

export { summarizeTemplateLive, withSnapshotValues };
