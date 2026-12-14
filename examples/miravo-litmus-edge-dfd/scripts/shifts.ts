import { z } from "zod";
import type { MiravoTemplate } from "../../../packages/shared/src/index.ts";
import type { catalogSchema } from "./evidence.ts";

const minute = 60_000;
const day = 1440 * minute;
const names = ["Day", "Afternoon", "Night"] as const;
const instant = z.iso.datetime().refine((value) => !/\.\d{4,}Z$/.test(value), {
  message: "Supply Detroit shift timestamps with at most millisecond precision.",
});
const detroit = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Detroit",
  timeZoneName: "longOffset",
});

function civilOffset(utc: number) {
  const zone = detroit.formatToParts(utc).find((part) => part.type === "timeZoneName")?.value;
  const match = zone?.match(/^GMT([+-])(\d\d):(\d\d)$/);
  if (!match) throw new Error("Use a Bun build with America/Detroit Intl timezone data.");
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * minute;
}

function clock(hhmm: string) {
  return (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * minute;
}

/** Attribute a UTC evidence instant to the running line and two reporting calendars.
 * Physical time starts at template local start on each run. Accelerated callers pass
 * catalog.startedAt + simulated elapsed time, never wall-clock ingestion time. */
export function detroitShifts(
  { shifts }: Pick<MiravoTemplate, "shifts">,
  catalog: Pick<z.infer<typeof catalogSchema>, "startedAt">,
) {
  if (!shifts || shifts.pattern.length !== names.length)
    throw new Error("Restore the three daily shifts in the Detroit template.");
  const started = Date.parse(instant.parse(catalog.startedAt));
  const physicalOffset = clock(shifts.start.slice(4)) - started;
  const fixedOffset = shifts.timezone_offset_h * 60 * minute;
  const pattern = [...shifts.pattern].sort((a, b) => clock(a.start) - clock(b.start));
  const schedule = pattern.map((shift, index) => {
    const name = names[index];
    if (
      !name ||
      new Set(shift.days).size !== 7 ||
      shift.end !== pattern[(index + 1) % pattern.length]?.start
    )
      throw new Error("Restore continuous daily shift coverage in the Detroit template.");
    const start = clock(shift.start);
    const duration = (clock(shift.end) - start + day) % day;
    const breaks = shift.breaks.map((pause) => {
      const from = (clock(pause.start) - start + day) % day;
      return { from, to: from + pause.minutes * minute };
    });
    return { name, start, duration, breaks };
  });

  function windowAt(local: number, toUtc: (boundary: number) => number) {
    for (const shift of schedule) {
      const elapsed = (((local - shift.start) % day) + day) % day;
      if (elapsed >= shift.duration) continue;
      const start = local - elapsed;
      return {
        name: shift.name,
        onBreak: shift.breaks.some(({ from, to }) => elapsed >= from && elapsed < to),
        startUtc: new Date(toUtc(start)).toISOString(),
        endUtc: new Date(toUtc(start + shift.duration)).toISOString(),
      };
    }
    throw new Error("Check Detroit shift coverage for the supplied UTC instant.");
  }

  return (at: string) => {
    const utc = Date.parse(instant.parse(at));
    if (utc < started)
      throw new Error("Select an instant at or after this run's catalog.startedAt.");
    const offset = civilOffset(utc);
    return {
      physical: windowAt(utc + physicalOffset, (local) => local - physicalOffset),
      fixed: windowAt(utc + fixedOffset, (local) => local - fixedOffset),
      civil: windowAt(utc + offset, (local) => local - civilOffset(local - offset)),
    };
  };
}
