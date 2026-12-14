import { expect, test } from "bun:test";
import { evaluateConditionFromProcessValues } from "./fault-condition.ts";

test("a failed process cannot trigger a fault from a stale reading, but an observation gap preserves process truth", () => {
  const members = new Map([["power", { value: 1, quality: "bad" as const, timestamp: 1 }]]);
  const process = new Map<string, number>();
  const triggered = () => evaluateConditionFromProcessValues("power > 0.5", process, members);
  expect(triggered()).toBe(false);
  process.set("power", 1);
  expect(triggered()).toBe(true);
  process.set("power", 0);
  expect(triggered()).toBe(false);
});
