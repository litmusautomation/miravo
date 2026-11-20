import type { EngineStateSnapshot } from "@miravo/shared";
import { formatLargeIntegerCount } from "@/lib/format";
import { useEngineStore } from "@/stores/engine-store";
import type { FloorThing, FloorThingKind } from "../layouts/layout";
import { Section } from "./asset-panel";
import { stateLabel, stateTone } from "./state-tone";
import { Kpi, StatusRow } from "./status-kit";

type LineSummary = NonNullable<EngineStateSnapshot["lines"]>[number];

const GROUPS: readonly (readonly [FloorThingKind, string, string])[] = [
  ["station", "Stations", "flow order"],
  ["utility", "Utilities", "shared services"],
];

function LinePanel({
  things,
  line,
  onSelect,
}: {
  readonly things: readonly FloorThing[];
  readonly line: LineSummary | undefined;
  readonly onSelect: (key: string) => void;
}) {
  const assets = useEngineStore((s) => s.assets);
  const faults = new Map(assets.map((a) => [a.id, a.activeFaults.length]));
  const stations = new Map(line?.stations.map((st) => [st.id, st]));
  const last = line?.stations.at(-1);
  const good = last?.good ?? 0;
  const scrap = line?.stations.reduce((n, st) => n + st.scrap, 0) ?? 0;
  const faulted = things.filter((t) => (faults.get(t.assetId) ?? 0) > 0).length;

  return (
    <>
      <div className="grid grid-cols-3 gap-3 px-4 pt-4 pb-5">
        <Kpi label="Shipped" value={formatLargeIntegerCount(good)} />
        <Kpi
          label="Yield"
          value={good + scrap > 0 ? `${((good / (good + scrap)) * 100).toFixed(1)}%` : "–"}
        />
        <Kpi label="Faulted" value={String(faulted)} />
      </div>
      {GROUPS.map(([kind, title, note]) => (
        <Section key={kind} title={title} note={note}>
          <ul className="-mx-2 flex flex-col">
            {things
              .filter((t) => t.kind === kind)
              .map((t) => {
                const st = stations.get(t.assetId);
                const isFaulted = (faults.get(t.assetId) ?? 0) > 0;
                const tone =
                  t.kind === "utility"
                    ? isFaulted
                      ? "fault"
                      : "live"
                    : stateTone(st?.state, isFaulted);
                return (
                  <StatusRow
                    key={t.key}
                    tone={tone}
                    name={t.name}
                    note={
                      isFaulted
                        ? "fault"
                        : st
                          ? `${stateLabel(st.state)} · ${formatLargeIntegerCount(st.good)}`
                          : t.assetId
                    }
                    onSelect={() => onSelect(t.key)}
                  />
                );
              })}
          </ul>
        </Section>
      ))}
    </>
  );
}

export { LinePanel };
