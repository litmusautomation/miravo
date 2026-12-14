import { expect, test } from "bun:test";
import { compare } from "./compare";

const open = {
  event_id: "one",
  status: "open",
  started_ms: 100,
  ended_ms: 0,
  station: "press",
  category: "stop",
  reason: "air",
};
const closed = { ...open, status: "closed", ended_ms: 200 };
const next = { ...open, event_id: "two", started_ms: 300 };
const sql = [closed, { ...open, ended_ms: null }, next].map((e) => JSON.stringify(e));
function message(e: typeof open, offset: number) {
  return JSON.stringify({ partition: 0, offset, value: JSON.stringify(e) });
}
const replay = [open, closed, next].map(message);
const first = replay.slice(0, 2);
const resumed = replay.slice(2);

test("matches both transitions despite late SQL insert and null open end", () => {
  expect(compare(first, resumed, replay, sql, 3)).toEqual({
    first: 2,
    resumed: 1,
    replayed: 3,
    matched: 3,
  });
});

test("rejects a resumed offset rewind, changed payload or truncated replay", () => {
  for (const row of [message(next, 1), message({ ...next, reason: "different" }, 2)]) {
    expect(() => compare(first, [row], replay, sql, 3)).toThrow("offset 2");
  }
  expect(() => compare(first, resumed, first, sql, 3)).toThrow("Incomplete capture");
});

test("refuses duplicate transitions even when the row counts agree", () => {
  const duplicate = message(open, 2);
  expect(() => compare(first, [duplicate], [...first, duplicate], sql, 3)).toThrow(
    "Duplicate Kafka",
  );
  expect(() => compare(first, resumed, replay, [sql[0], sql[0], sql[2]], 3)).toThrow(
    "Duplicate SQL",
  );
});

test("checks SQL coverage in both directions and validates the closing timestamp", () => {
  for (const rows of [
    sql.slice(1),
    [...sql, JSON.stringify({ ...next, event_id: "three" })],
    [JSON.stringify({ ...closed, ended_ms: 201 }), ...sql.slice(1)],
  ]) {
    expect(() => compare(first, resumed, replay, rows, 3)).toThrow("SQL mismatch");
  }
});
