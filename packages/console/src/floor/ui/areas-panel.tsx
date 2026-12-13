import { useEngineStore } from "@/stores/engine-store";
import type { FloorThing } from "../layouts/layout";
import type { AssetStatus } from "../runtime";
import { Section } from "./asset-panel";
import { isStoppedState, LAMP_TONE, stateLabel } from "./state-tone";
import { Kpi, StatusRow } from "./status-kit";

function LevelRow({ name, level }: { readonly name: string; readonly level: number }) {
  return (
    <li className="flex items-center gap-3">
      <span className="w-28 shrink-0 truncate text-xs text-muted-foreground">{name}</span>
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full bg-info"
          style={{ width: `${Math.max(0, Math.min(100, level))}%` }}
        />
      </span>
      <span className="w-10 shrink-0 text-right font-mono text-[11px] tabular-nums">
        {level.toFixed(0)} %
      </span>
    </li>
  );
}

function areaKpis(statuses: readonly AssetStatus[]) {
  const faulted = statuses.filter(([, lamp]) => lamp === "r").length;
  const stopped = statuses.filter(([state, lamp]) => lamp !== "r" && isStoppedState(state)).length;
  return [
    { label: "Online", value: String(statuses.length - faulted - stopped) },
    { label: "Stopped", value: String(stopped) },
    { label: "Faulted", value: String(faulted) },
  ];
}

function AreasPanel({
  things,
  status,
  summarize = areaKpis,
  onSelect,
}: {
  readonly things: readonly FloorThing[];
  readonly status: (key: string) => AssetStatus;
  readonly summarize?: (
    statuses: readonly AssetStatus[],
  ) => readonly { label: string; value: string }[];
  readonly onSelect: (key: string) => void;
}) {
  const memberValues = useEngineStore((s) => s.memberValues);
  const rows = things.map((t) => ({ thing: t, status: status(t.key) }));
  const kpis = summarize(rows.map((r) => r.status));
  const levels = things.flatMap((t) => {
    const v = memberValues.get(t.assetId)?.get("level_percent")?.value;
    return typeof v === "number" ? [{ name: t.name, level: v }] : [];
  });
  const areas = [...new Set(things.map((t) => t.area ?? ""))];

  return (
    <>
      <div className="grid grid-cols-3 gap-3 px-4 pt-4 pb-5">
        {kpis.map((k) => (
          <Kpi key={k.label} {...k} />
        ))}
      </div>
      {levels.length > 0 ? (
        <Section title="Levels" note="live">
          <ul className="flex flex-col gap-2.5">
            {levels.map((l) => (
              <LevelRow key={l.name} name={l.name} level={l.level} />
            ))}
          </ul>
        </Section>
      ) : null}
      {areas.map((area) => (
        <Section key={area} title={area} note="flow order">
          <ul className="-mx-2 flex flex-col">
            {rows
              .filter((r) => (r.thing.area ?? "") === area)
              .map(({ thing, status: [label, lamp, quality] }) => (
                <StatusRow
                  key={thing.key}
                  tone={LAMP_TONE[lamp]}
                  name={thing.name}
                  note={
                    quality
                      ? `${stateLabel(label)} · ${quality.map(stateLabel).join(", ")}`
                      : stateLabel(label)
                  }
                  onSelect={() => onSelect(thing.key)}
                />
              ))}
          </ul>
        </Section>
      ))}
    </>
  );
}

export { AreasPanel };
