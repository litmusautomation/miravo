import type { MiravoTemplate } from "@miravo/shared";
export type Shifts = MiravoTemplate["shifts"];
const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const DAY = 86400;
const WEEK = 7 * DAY;
function clock(value: string): number {
  const [h = "0", m = "0"] = value.split(":");
  return Number(h) * 3600 + Number(m) * 60;
}

/** Local weekly calendar: start is already local, so timezone offset does not shift it. */
export function calendarAt(
  shifts: Shifts,
  time: number,
): { scheduled: boolean; onBreak: boolean; next: number } {
  if (!shifts) return { scheduled: true, onBreak: false, next: Infinity };
  const [day = "mon", start = "06:00"] = shifts.start.split(" ");
  const origin = DAYS.indexOf(day) * DAY + clock(start);
  const absolute = origin + time;
  const week = Math.floor(absolute / WEEK) * WEEK;
  let scheduled = false;
  let onBreak = false;
  let next = Infinity;
  for (const base of [week - WEEK, week, week + WEEK])
    for (const shift of shifts.pattern)
      for (const d of shift.days) {
        const begin = base + DAYS.indexOf(d) * DAY + clock(shift.start);
        let end = base + DAYS.indexOf(d) * DAY + clock(shift.end);
        if (end <= begin) end += DAY;
        const active = absolute >= begin && absolute < end;
        scheduled ||= active;
        const boundaries = [begin, end];
        for (const pause of shift.breaks) {
          let b = base + DAYS.indexOf(d) * DAY + clock(pause.start);
          if (b < begin) b += DAY;
          const e = Math.min(b + pause.minutes * 60, end);
          if (active && absolute >= b && absolute < e) onBreak = true;
          boundaries.push(b, e);
        }
        for (const boundary of boundaries)
          if (boundary > absolute + 1e-9) next = Math.min(next, boundary - origin);
      }
  return { scheduled, onBreak, next };
}
