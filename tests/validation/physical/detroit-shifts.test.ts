import { expect, test } from "bun:test";
import { join } from "node:path";
import { detroitShifts } from "../../../examples/miravo-litmus-edge-dfd/scripts/shifts.ts";
import { loadTemplate } from "../../../packages/core/src/config-loader.ts";
import { calendarAt } from "../../../packages/core/src/line/calendar.ts";

const template = await loadTemplate(
  join(
    import.meta.dir,
    "../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
  ),
);
const startedAt = "2026-01-12T10:00:00.000Z";
const at = detroitShifts(template, { startedAt });

test("physical shifts follow elapsed run time, not the Detroit hour at restart", () => {
  const restart = detroitShifts(template, { startedAt: "2026-01-12T23:37:00Z" });
  const event = restart("2026-01-13T03:37:00Z");
  expect(event.physical).toEqual({
    name: "Day",
    onBreak: true,
    startUtc: "2026-01-12T23:37:00.000Z",
    endUtc: "2026-01-13T07:37:00.000Z",
  });
  expect(event.fixed.name).toBe("Night");
  expect(event.civil.name).toBe("Night");
});

test("fixed UTC-04 and aligned physical windows include their start and exclude their end", () => {
  const hourMs = 3_600_000;
  const breakStart = 4 * hourMs;
  const breakEnd = breakStart + 15 * 60_000;
  const shiftEnd = 8 * hourMs;
  for (const [hour, name, next] of [
    [0, "Day", "Afternoon"],
    [8, "Afternoon", "Night"],
    [16, "Night", "Day"],
  ] as const) {
    const start = Date.parse(startedAt) + hour * hourMs;
    for (const [ms, onBreak] of [
      [0, false],
      [breakStart - 1, false],
      [breakStart, true],
      [breakEnd - 1, true],
      [breakEnd, false],
      [shiftEnd - 1, false],
      [shiftEnd, false],
    ] as const) {
      const utc = start + ms;
      const { physical, fixed } = at(new Date(utc).toISOString());
      expect(fixed.name).toBe(ms === shiftEnd ? next : name);
      expect(fixed.onBreak).toBe(onBreak);
      expect(physical).toEqual(fixed);
      expect(physical.onBreak).toBe(
        calendarAt(template.shifts, (utc - Date.parse(startedAt)) / 1000).onBreak,
      );
    }
  }
});

test("winter midnight retains the prior local date's Night shift regardless of host zone", () => {
  const midnight = at("2026-01-13T05:00:00Z");
  expect(midnight.civil.startUtc).toBe("2026-01-13T03:00:00.000Z");
  expect(midnight.fixed.startUtc).toBe("2026-01-13T02:00:00.000Z");
  expect(at("2026-01-13T04:00:00Z").fixed).toEqual(midnight.fixed);
  expect(at("2026-01-13T10:00:00Z").civil.name).toBe("Night");
  expect(at("2026-01-13T11:00:00Z").civil.name).toBe("Day");
});

test("spring skips civil 02:00 and its break, not the physical break", () => {
  const before = at("2026-03-08T06:00:00Z");
  expect(before.physical.onBreak).toBe(true);
  for (const instant of [before, at("2026-03-08T06:59:59.999Z"), at("2026-03-08T07:00:00Z")]) {
    expect(instant.civil).toEqual({
      name: "Night",
      onBreak: false,
      startUtc: "2026-03-08T03:00:00.000Z",
      endUtc: "2026-03-08T10:00:00.000Z",
    });
  }
});

test("both autumn 01:00 hours share a nine-hour Night; civil break starts after the repeat", () => {
  for (const hour of ["05", "06"]) {
    expect(at(`2026-11-01T${hour}:00:00Z`).civil).toEqual({
      name: "Night",
      onBreak: false,
      startUtc: "2026-11-01T02:00:00.000Z",
      endUtc: "2026-11-01T11:00:00.000Z",
    });
  }
  expect(at("2026-11-01T06:00:00Z").fixed.onBreak).toBe(true);
  expect(at("2026-11-01T07:00:00Z").civil.onBreak).toBe(true);
  expect(at("2026-11-01T07:15:00Z").civil.onBreak).toBe(false);
});

test("rejects host-local timestamps and evidence before the run", () => {
  expect(() => at("2026-01-12T10:00:00")).toThrow();
  expect(() => at("2026-01-12T09:59:59.999Z")).toThrow("catalog.startedAt");
});
