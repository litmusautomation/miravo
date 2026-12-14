import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publish, receipt, releaseFor, snapshot } from "./journal.ts";

const runId = "33f7a750-0316-41f4-8bdc-6c0f8720e1bb";
const request = {
  sequence: 2,
  runId,
  flow: "detroit",
  lotSeq: 2,
  productCode: "DET-B",
  quantity: 400,
  requestedAt: "2026-01-01T00:00:00.000Z",
  acceptedAt: null,
  orderId: null,
};
test("release names the scheduled recipe and rejects incompatible acknowledgements", () => {
  expect(releaseFor(request)).toEqual({
    version: 1,
    runId,
    flow: "detroit",
    lotSeq: 2,
    productCode: "DET-B",
    quantity: 400,
    orderId: `DET-${runId}-2`,
    revision: "B1",
    material: "4340",
    plannedAt: request.requestedAt,
  });
  for (const invalid of [
    { productCode: "DET-C" },
    { quantity: 0 },
    { orderId: `DET-${runId}-1`, acceptedAt: request.requestedAt },
    { acceptedAt: request.requestedAt },
  ])
    expect(() => releaseFor({ ...request, ...invalid })).toThrow("Invalid order");
});

test("inspection retains both measured attempts, never hidden dimensions or a serial from another lot", () => {
  const readings = [
    { attempt: 1, time: 10, measured: 42.019, decision: "recheck" },
    { attempt: 2, time: 11, measured: 42.022, decision: "reject" },
  ];
  const step = {
    station: "conveyor-inspect",
    disposition: "scrap",
    inspection: { unit: "mm", lower: 41.98, upper: 42.02, readings },
  };
  const row = {
    ...request,
    version: 1,
    recordedAt: request.requestedAt,
    serialSeq: 401,
    serialId: `${runId}:401`,
    station: step.station,
    disposition: step.disposition,
    history: JSON.stringify([
      { ...step, trueDimensionMm: 42.021, inspection: { ...step.inspection, actual: 42.021 } },
    ]),
  };
  expect(JSON.parse(receipt(row, 400).history)).toEqual([step]);
  const station = `acme-detroit-${step.station}`;
  const live = receipt({ ...row, station, history: JSON.stringify([{ ...step, station }]) }, 400);
  expect(live.station).toBe("conveyor-inspect");
  expect(live.previous).toBe("press-op40");
  expect(JSON.parse(live.history)).toEqual([step]);
  expect(() => receipt({ ...row, station: `acme-detroit-${station}` }, 400)).toThrow(
    "Unexpected serial",
  );
  expect(() => receipt({ ...row, serialSeq: 400, serialId: `${runId}:400` }, 400)).toThrow(
    "Unexpected serial",
  );
});

test("journal replay bounds both streams and waits for order context before consuming parts", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE order_requests(sequence INTEGER PRIMARY KEY, runId TEXT DEFAULT 'modern', requestedAt TEXT DEFAULT '2025-01-01T00:00:00.000Z');
 INSERT INTO order_requests(sequence) WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<33) SELECT x FROM n;
 CREATE TABLE completions(sequence INTEGER PRIMARY KEY,version,flow,runId,lotSeq,productCode,serialId,serialSeq,station,disposition,recordedAt,history);
 INSERT INTO completions(sequence) WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<129) SELECT x FROM n;`);
  const initial = snapshot(db, 0, 0);
  expect(initial.requests.at(-1)?.sequence).toBe(32);
  expect(initial.completions).toHaveLength(0);
  expect(initial.drained).toBe(false);
  const backlog = snapshot(db, 32, 0);
  expect(backlog.completions.at(-1)?.sequence).toBe(128);
  expect(backlog.drained).toBe(false);
  expect(snapshot(db, 33, 128).drained).toBe(true);
  expect(snapshot(db, 33, 129).drained).toBe(true);
  expect(snapshot(db, 33, 128).completions.map((row) => row.sequence)).toEqual([129]);
  expect(() => snapshot(db, 34, 129)).toThrow("Missing order cursor");
  db.exec("DELETE FROM completions WHERE sequence=1");
  expect(() => snapshot(db, 33, 0)).toThrow("Missing completion sequence 1 through 1");
  db.exec(`UPDATE completions SET recordedAt='2024-01-01T00:00:00.000Z' WHERE sequence=2`);
  expect(snapshot(db, 33, 0).completions[0]?.sequence).toBe(2);
  db.exec("DELETE FROM completions WHERE sequence=128");
  expect(() => snapshot(db, 33, 127)).toThrow("Missing completion sequence 128");
  expect(() => snapshot(db, 33, 128)).toThrow("Missing completion cursor");
  db.exec(`UPDATE completions SET recordedAt='2024-01-01T00:00:00.000Z' WHERE sequence=129`);
  expect(() => snapshot(db, 33, 127, 3)).toThrow("Missing completion sequence 128");
  expect(() => snapshot(db, 33, 2)).toThrow("Missing completion sequence 128");
  db.exec(`UPDATE completions SET recordedAt='2024-01-01T00:00:00.000Z'`);
  expect(snapshot(db, 33, 127).completions.at(-1)?.sequence).toBe(129);
  db.exec("UPDATE completions SET runId='modern' WHERE sequence=127");
  expect(() => snapshot(db, 33, 126)).toThrow("Missing completion sequence 128");
  db.exec("DELETE FROM order_requests WHERE sequence=32");
  expect(() => snapshot(db, 31, 127)).toThrow("Missing order sequence 32");
});

test("an overlapping poll cannot supersede a publisher between reservation and rename", async () => {
  const dir = mkdtempSync(join(tmpdir(), "detroit-publish-"));
  const path = join(dir, "release.json");
  try {
    const pending = releaseFor(request);
    await publish(path, async () => {
      await expect(publish(path, async () => ({ pending }))).rejects.toThrow("locked");
      expect(await Bun.file(path).exists()).toBe(false);
      return {};
    });
    await publish(path, async () => ({ pending }));
    expect(await Bun.file(path).json()).toEqual(pending);
    await publish(path, async () => ({}));
    expect(await Bun.file(path).exists()).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
