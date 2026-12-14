import assert from "node:assert/strict";
import { SQL } from "bun";
import { exportBundle } from "./evidence-bundle";

const url = Bun.env.DETROIT_TEST_DATABASE_URL;
if (!url)
  throw new Error("Set DETROIT_TEST_DATABASE_URL to a disposable initialized owner database.");
const run = "43ebfa50-24c0-4200-a948-90085482dfca";
const start = "2026-01-01T00:00:00.000Z";
const end = "2026-01-01T00:00:10.000Z";
const args = [run, start, end, "--edge"];
await using db = new SQL(url);
const tx = await db.reserve();
try {
  await tx`BEGIN`;
  await tx`INSERT INTO business_requests VALUES
    (-2, ${run}, 'fixture', 'DET-A', 1, ${start}),
    (-1, 'next', 'fixture-next', 'DET-A', 1, ${end})`;
  await tx`INSERT INTO correlation_events
    (id, event_id, status, site, root_asset, root_signal, root_value, affected_assets, summary, started_ms, ended_ms, duration_s)
    SELECT id, event, state, 'Detroit', 'compressor-001', 'header_pressure', pressure, 'private', note,
      1767225600000 + onset, 1767225600000 + finish, duration
    FROM (VALUES
      (-1, 'queued', 'closed', 5.8, 'private', 0, 5000, 5),
      (-2, 'cutoff', 'open', 5.2, 'private', 0, NULL, NULL),
      (-3, 'cutoff', 'closed', 5.2, 'private', 0, 10000, 10),
      (-4, 'lost', 'open', 5.3, 'private', 0, NULL, NULL),
      (-5, 'lost', 'closed', 5.3, 'unobserved: gap', 0, 6000, NULL),
      (-6, 'queued', 'open', 5.8, 'private', 1000, NULL, NULL),
      (-7, 'conflict', 'open', 5.5, 'private', 0, NULL, NULL),
      (-8, 'conflict', 'closed', 5.5, 'private', 0, 4000, 4),
      (-11, 'mismatch', 'closed', 5.4, 'private', 0, 3000, 3)
    ) AS transitions(id, event, state, pressure, note, onset, finish, duration)`;
  await tx`INSERT INTO correlation_events
    (id, event_id, status, site, root_asset, root_signal, root_value, affected_assets, summary, started_ms)
    VALUES (-12, 'mismatch', 'open', 'Detroit', 'pump-coolant', 'header_pressure', 5.4, 'private', 'private', 1767225600000)`;
  const cutoff = [run, start, "2026-01-01T00:00:05Z", "--edge"];
  await tx`SET LOCAL ROLE acme_reader`;
  const before = (await exportBundle(tx, cutoff)).edge?.correlations.rows;
  assert.deepEqual(before, [
    {
      started_at: start,
      ended_at: "2026-01-01T00:00:04.000Z",
      root_asset: "compressor-001",
      root_signal: "header_pressure",
      root_value: 5.5,
      uncertainty: "correlation only",
    },
  ]);
  await tx`RESET ROLE`;
  await tx`INSERT INTO correlation_events
    (id, event_id, status, site, root_asset, root_signal, root_value, affected_assets, summary, started_ms, ended_ms, duration_s)
    VALUES (-9, 'conflict', 'closed', 'Detroit', 'compressor-001', 'header_pressure', 5.5, 'private', 'private', 1767225600000, 1767225607000, 7)`;
  await tx`SET LOCAL ROLE acme_reader`;
  assert.deepEqual((await exportBundle(tx, cutoff)).edge?.correlations.rows, before);
  assert.deepEqual((await exportBundle(tx, args)).edge?.correlations.rows, []);
  await tx`RESET ROLE`;
  await tx`INSERT INTO correlation_events
    (id, event_id, status, site, root_asset, root_signal, root_value, affected_assets, summary, started_ms)
    VALUES (-10, 'queued', 'open', 'Detroit', 'compressor-001', 'header_pressure', 5.8, 'private', 'private', 1767225600000)`;
  await tx`SET LOCAL ROLE acme_reader`;
  const bundle = await exportBundle(tx, args);
  assert.deepEqual(bundle.edge?.correlations.rows, [
    {
      started_at: start,
      ended_at: "2026-01-01T00:00:05.000Z",
      root_asset: "compressor-001",
      root_signal: "header_pressure",
      root_value: 5.8,
      uncertainty: "correlation only",
    },
  ]);
  assert.deepEqual((await exportBundle(tx, cutoff)).edge?.correlations.rows, before);
} finally {
  await tx`ROLLBACK`;
  tx.release();
}
