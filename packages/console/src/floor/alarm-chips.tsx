import { useState } from "react";
import { cn } from "@/lib/utils";
import type { FloorThing } from "./layouts/layout";

/** Chips shown at once on a wide floor; a narrow floor shows only the count until opened. */
const WIDE_CHIPS = 3;

interface Alarm {
  readonly thing: FloorThing;
  readonly fault: string;
  /** A scrap or derate fault on a machine that keeps running: an amber warning, not a trip. */
  readonly quality: boolean;
}

const CHIP =
  "flex max-w-full items-center gap-2 rounded-[var(--miravo-radius-pill)] border bg-background/90 px-2.5 py-1 text-[11px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring";
const TONE = {
  trip: "border-destructive/40 text-destructive hover:border-destructive/70",
  quality: "border-warning/40 text-warning hover:border-warning/70",
};
const DOT = { trip: "bg-destructive", quality: "bg-warning" };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function AlarmChips({
  alarms,
  onSelect,
}: {
  readonly alarms: readonly Alarm[];
  readonly onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!alarms.length) return null;
  const extra = alarms.length - WIDE_CHIPS;
  const warnings = alarms.filter((a) => a.quality).length;
  const trips = alarms.length - warnings;
  const tone = trips ? "trip" : "quality";
  const count = [trips ? plural(trips, "alarm") : "", warnings ? plural(warnings, "warning") : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="pointer-events-auto ml-auto flex max-h-full max-w-full flex-col items-end gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={cn(CHIP, TONE[tone], "font-medium", extra > 0 ? "" : "@3xl:hidden")}
      >
        <span className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} />
        {open ? "Hide alarms" : extra > 0 ? `${count} · show all` : count}
      </button>
      <ul className="-mr-1 flex min-h-0 max-w-full flex-col items-end gap-1.5 overflow-y-auto overscroll-contain pr-1">
        {alarms.map(({ thing, fault, quality }, i) => (
          <li
            key={`${thing.key}:${fault}`}
            className={cn(
              "max-w-full",
              !open && "@max-3xl:hidden",
              !open && i >= WIDE_CHIPS && "hidden",
            )}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelect(thing.key);
              }}
              className={cn(CHIP, TONE[quality ? "quality" : "trip"])}
            >
              <span
                className={cn(
                  "size-1.5 shrink-0 animate-pulse rounded-full",
                  DOT[quality ? "quality" : "trip"],
                )}
              />
              <span className="shrink-0 font-medium">{thing.name}</span>
              <span className="min-w-0 truncate font-mono text-[10px] opacity-80">
                {fault.replace(/_/g, " ")}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export { AlarmChips };
