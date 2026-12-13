import type { StatusPillTone } from "@/components/console-panel";
import { useEngineStore } from "@/stores/engine-store";
import type { FloorThing } from "../layouts/layout";
import type { AssetStatus, Lamp } from "../runtime";
import { Section } from "./asset-panel";
import { isStoppedState, stateLabel } from "./state-tone";
import { Kpi, StatusRow } from "./status-kit";

const LAMP_TONE: Readonly<Record<Lamp, StatusPillTone>> = {
  g: "live",
  a: "idle",
  r: "fault",
  "": "off",
};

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

function AreasPanel({
  things,
  status,
  onSelect,
}: {
  readonly things: readonly FloorThing[];
  readonly status: (key: string) => AssetStatus;
  readonly onSelect: (key: string) => void;
}) {
  const memberValues = useEngineStore((s) => s.memberValues);
  const rows = things.map((t) => ({ thing: t, status: status(t.key) }));
  const faulted = rows.filter((r) => r.status[1] === "r").length;
  const stopped = rows.filter((r) => r.status[1] !== "r" && isStoppedState(r.status[0])).length;
  const online = rows.length - faulted - stopped;
  const levels = things.flatMap((t) => {
    const v = memberValues.get(t.assetId)?.get("level_percent")?.value;
    return typeof v === "number" ? [{ name: t.name, level: v }] : [];
  });
  const areas = [...new Set(things.map((t) => t.area ?? ""))];

  return (
    <>
      <div className="grid grid-cols-3 gap-3 px-4 pt-4 pb-5">
        <Kpi label="Online" value={String(online)} />
        <Kpi label="Stopped" value={String(stopped)} />
        <Kpi label="Faulted" value={String(faulted)} />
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
