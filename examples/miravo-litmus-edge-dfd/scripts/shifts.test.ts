import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadTemplate } from "../../../packages/core/src/config-loader.ts";
import { detroitShifts } from "./shifts.ts";

const template = await loadTemplate(
  join(import.meta.dir, "../miravo/acme-detroit/acme-detroit.miravo.yaml"),
);

test("shift attribution refuses sub-millisecond run and event clocks before rounding", () => {
  const at = detroitShifts(template, { startedAt: "2026-01-12T10:00:00.001Z" });
  expect(at("2026-01-12T14:00:00.000Z").physical.onBreak).toBe(false);
  expect(at("2026-01-12T14:00:00.001Z").physical.onBreak).toBe(true);
  expect(() => at("2026-01-12T14:00:00.000900Z")).toThrow(/millisecond/);
  expect(() => detroitShifts(template, { startedAt: "2026-01-12T10:00:00.000200Z" })).toThrow(
    /millisecond/,
  );
});
