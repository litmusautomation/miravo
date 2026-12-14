import { expect, test } from "bun:test";
import { compare } from "./compare";

const open = {
  event_id: "one",
  status: "open",
  started_ms: 100,
  ended_ms: 0,
  site: "Detroit",
  area: "Production",
  line: "Line-1",
  duration_s: null,
  station: "press",
  category: "stop",
  reason: "air",
};
const closed = { ...open, status: "closed", ended_ms: 200 };
const next = { ...open, event_id: "two", started_ms: 300 };
const sql = [closed, { ...open, ended_ms: null }, next].map((e) => JSON.stringify(e));
function message(e: unknown, offset: number) {
  return JSON.stringify({ partition: 0, offset, value: JSON.stringify(e) });
}
const replay = [open, closed, next].map(message);
const first = replay.slice(0, 2);
const resumed = replay.slice(2);
const window = { from: 100, to: 400, stopped: 2, runStart: 50, runEnd: 401 };

test("rejects a restart during the window or a replay carrying another run's events", () => {
  for (const bounds of [{ runEnd: 399 }, { runStart: 101 }]) {
    expect(() => compare(first, resumed, replay, sql, 3, { ...window, ...bounds })).toThrow("run");
  }
  const prior = { ...closed, event_id: "prior", started_ms: 49 };
  const records = [open, prior, next].map(message);
  expect(() =>
    compare(
      records.slice(0, 2),
      resumed,
      records,
      [JSON.stringify(prior), ...sql.slice(1)],
      3,
      window,
    ),
  ).toThrow("run");
  const later = message({ ...next, event_id: "three", started_ms: 401 }, 3);
  expect(() => compare(first, [...resumed, later], [...replay, later], sql, 4, window)).toThrow(
    "run",
  );
});

test("matching events from another site cannot qualify a Detroit run", () => {
  const foreign = [open, closed, next].map((row) => ({ ...row, site: "other" }));
  const records = foreign.map(message);
  const rows = foreign.map((row) => JSON.stringify(row));
  expect(() => compare(records.slice(0, 2), records.slice(2), records, rows, 3, window)).toThrow(
    "Invalid Kafka",
  );
  expect(() => compare(first, resumed, replay, rows, 3, window)).toThrow("Invalid SQL");
});

test("preserves unknown recovery duration and location on both routes", () => {
  const uncertain = { ...closed, reason: "unobserved:air" };
  const rows = [JSON.stringify(uncertain), ...sql.slice(1)];
  for (const change of [
    { duration_s: 0 },
    { duration_s: undefined },
    { site: "other" },
    { area: "other" },
    { line: "other" },
  ]) {
    const records = [open, { ...uncertain, ...change }, next].map(message);
    expect(() => compare(records.slice(0, 2), resumed, records, rows, 3, window)).toThrow(
      /SQL mismatch|Invalid Kafka/,
    );
  }
});

test("matches both transitions despite late SQL insert and null open end", () => {
  expect(compare(first, resumed, replay, sql, 3, window)).toEqual({
    first: 2,
    resumed: 1,
    replayed: 3,
    matched: 3,
  });
});

test("excludes ongoing traffic at the end but never treats it as a qualifying paused delivery", () => {
  const later = message({ ...next, event_id: "three", started_ms: 400 }, 3);
  const records = [...replay, later];
  expect(compare(first, records.slice(2), records, sql, 4, window).matched).toBe(3);
  expect(() =>
    compare(first, records.slice(2), records, sql, 4, { ...window, stopped: 3 }),
  ).toThrow("delivery during pause");
});

test("rejects a resumed offset rewind, changed payload or truncated replay", () => {
  for (const row of [message(next, 1), message({ ...next, reason: "different" }, 2)]) {
    expect(() => compare(first, [row], replay, sql, 3, window)).toThrow("offset 2");
  }
  expect(() => compare(first, resumed, first, sql, 3, window)).toThrow("Incomplete capture");
});

test("refuses duplicate transitions even when the row counts agree", () => {
  const duplicate = message(open, 2);
  expect(() => compare(first, [duplicate], [...first, duplicate], sql, 3, window)).toThrow(
    "Duplicate Kafka",
  );
  expect(() => compare(first, resumed, replay, [sql[0], sql[0], sql[2]], 3, window)).toThrow(
    "Duplicate SQL",
  );
});

test("checks SQL coverage in both directions and validates the closing timestamp", () => {
  for (const rows of [
    sql.slice(1),
    [...sql, JSON.stringify({ ...next, event_id: "three" })],
    [JSON.stringify({ ...closed, ended_ms: 201 }), ...sql.slice(1)],
  ]) {
    expect(() => compare(first, resumed, replay, rows, 3, window)).toThrow("SQL mismatch");
  }
});
