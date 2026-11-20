import type { ModelSchema } from "@miravo/shared";
import { stateLabel, stateTone } from "@/floor/ui/state-tone";
import type { AssetSummary, LineSummary } from "@/stores/engine-store";
import { headlineReadings } from "./headline-readings";

type MemberValues = ReadonlyMap<
  string,
  ReadonlyMap<string, { readonly value: number | string | boolean }>
>;
type Tone = ReturnType<typeof stateTone>;

interface LiveRow {
  readonly id: string;
  readonly tone: Tone;
  readonly state: string;
  readonly reading: string | null;
}

interface LiveArea {
  readonly name: string;
  readonly rows: readonly LiveRow[];
}

interface LiveKpi {
  readonly label: string;
  readonly value: string;
}

interface TemplateLive {
  readonly kpis: readonly LiveKpi[];
  readonly areas: readonly LiveArea[];
}

interface TemplateLiveInput {
  readonly assetIds: readonly string[];
  readonly assets: readonly Pick<AssetSummary, "id" | "model" | "browsePath" | "activeFaults">[];
  readonly lines: readonly LineSummary[];
  readonly memberValues: MemberValues;
  readonly schemas: ReadonlyMap<string, ModelSchema>;
}

const OTHER = "Other assets";

function formatReading(value: number, unit: string): string {
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${unit}`;
}

function areaOf(browsePath: readonly string[]): string {
  return browsePath.length >= 3 ? (browsePath.at(-3) ?? OTHER) : OTHER;
}

function summarizeTemplateLive(input: TemplateLiveInput): TemplateLive {
  const ids = new Set(input.assetIds);
  const stations = new Map(
    input.lines.flatMap((l) =>
      l.stations.filter((s) => ids.has(s.id)).map((s) => [s.id, s] as const),
    ),
  );
  const mine = input.assets.filter((a) => ids.has(a.id));

  const areas = new Map<string, LiveRow[]>();
  for (const asset of mine) {
    const members = input.memberValues.get(asset.id);
    const faulted = asset.activeFaults.length > 0;
    const station = stations.get(asset.id);
    const availability = members?.get("availability_state")?.value;
    const command = members?.get("run_command")?.value;
    let state = station?.state ?? "running";
    if (faulted) state = "fault";
    else if (!station && typeof availability === "string") state = availability;
    else if (!station && command !== undefined && Number(command) === 0) state = "stopped";
    const headline = headlineReadings(input.schemas.get(asset.model), 1)[0];
    const raw = headline ? members?.get(headline.member)?.value : undefined;
    const row: LiveRow = {
      id: asset.id,
      tone: stateTone(state, faulted || state === "faulted"),
      state: stateLabel(state),
      reading: headline && typeof raw === "number" ? formatReading(raw, headline.unit) : null,
    };
    const key = areaOf(asset.browsePath);
    areas.set(key, [...(areas.get(key) ?? []), row]);
  }

  const rows = [...areas.values()].flat();
  const faulted = rows.filter((r) => r.tone === "fault").length;
  const lines = input.lines.filter((l) => l.stations.some((s) => stations.has(s.id)));
  let kpis: LiveKpi[];
  if (lines.length > 0) {
    const good = lines.reduce((n, l) => n + (l.stations.at(-1)?.good ?? 0), 0);
    const scrap = lines.reduce((n, l) => n + l.stations.reduce((s, st) => s + st.scrap, 0), 0);
    kpis = [
      { label: "Shipped", value: String(good) },
      {
        label: "Yield",
        value: good + scrap > 0 ? `${((good / (good + scrap)) * 100).toFixed(1)}%` : "–",
      },
      { label: "Faulted", value: String(faulted) },
    ];
  } else {
    const stopped = rows.filter((r) => r.state === "stopped").length;
    kpis = [
      { label: "Online", value: String(rows.length - faulted - stopped) },
      { label: "Stopped", value: String(stopped) },
      { label: "Faulted", value: String(faulted) },
    ];
  }
  return { kpis, areas: [...areas].map(([name, r]) => ({ name, rows: r })) };
}

export { summarizeTemplateLive };
