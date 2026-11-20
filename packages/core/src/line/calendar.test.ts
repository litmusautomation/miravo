import { expect, test } from "bun:test";
import type { MiravoTemplate } from "@miravo/shared";
import { calendarAt } from "./calendar.ts";

test("overnight Sunday shift, midnight break, weekly recurrence and local start", () => {
  const shifts: MiravoTemplate["shifts"] = {
    start: "sun 22:00",
    timezone_offset_h: 7,
    pattern: [
      { days: ["sun"], start: "22:00", end: "02:00", breaks: [{ start: "00:00", minutes: 15 }] },
    ],
    changeovers: [],
  };
  expect(calendarAt(shifts, 0)).toEqual({ scheduled: true, onBreak: false, next: 7200 });
  expect(calendarAt(shifts, 7200)).toEqual({ scheduled: true, onBreak: true, next: 8100 });
  expect(calendarAt(shifts, 8100)).toEqual({ scheduled: true, onBreak: false, next: 14400 });
  expect(calendarAt(shifts, 14400).scheduled).toBe(false);
  expect(calendarAt(shifts, 604800)).toEqual({ scheduled: true, onBreak: false, next: 612000 });
  expect(calendarAt(undefined, 999999)).toEqual({
    scheduled: true,
    onBreak: false,
    next: Infinity,
  });
});
