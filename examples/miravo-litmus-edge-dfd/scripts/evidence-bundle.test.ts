import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { exportBundle } from "./evidence-bundle";

const run = "43ebfa50-24c0-4200-a948-90085482dfca";
const start = "2026-01-01T00:00:00.000Z";
const end = "2026-01-01T00:00:10.000Z";
const middle = "2026-01-01T00:00:05.000Z";

async function fixture() {
  const db = new SQL("sqlite://:memory:");
  await db`CREATE TABLE ops_runs(run_id text, started_at text, ended_at text)`;
  await db`INSERT INTO ops_runs VALUES (${run}, ${start}, ${end})`;
  await db`CREATE TABLE sensor_history(time text, asset text, tag text, value real)`;
  await db`CREATE TABLE ops_orders(run_id text, order_id text, product text, revision text, accepted_at text, status text, planned_at text, lot_seq integer, material text, quantity integer)`;
  await db`CREATE TABLE ops_parts(run_id text, order_id text, serial_id text, station text, disposition text, occurred_at text, history text, previous_state text)`;
  await db`CREATE TABLE ops_quality_audits(run_id text, serial_id text, measured_at text, recorded_at text, measured_mm real, lower_mm real, upper_mm real)`;
  await db`CREATE TABLE kpi_energy(time text, kw_plant real, kw_production real, kw_utilities real, kw_vfd_001 real)`;
  return db;
}

test("exports only known observations and gauge facts, with missing drive coverage and no later audit", async () => {
  await using db = await fixture();
  await db`INSERT INTO sensor_history VALUES
    (${end}, 'compressor-001', 'header_pressure', 7), (${start}, 'compressor-001', 'fault', 5),
    (${middle}, 'compressor-001', 'header_pressure', NULL), (${start}, 'compressor-001', 'header_pressure', 0)`;
  const serial = `${run}:1`;
  const order = `DET-${run}-1`;
  await db`INSERT INTO ops_orders VALUES (${run}, ${order}, 'DET-A', 'A1', ${start}, 'private', ${start}, 1, '4140', 400)`;
  const history = JSON.stringify([
    {
      inspection: {
        unit: "mm",
        lower: 39.98,
        upper: 40.02,
        readings: [{ measured: 40.001, time: 250, note: "private" }],
        hidden: "private",
      },
    },
  ]);
  await db`INSERT INTO ops_parts VALUES
    (${run}, ${order}, ${serial}, 'conveyor-inspect', 'good', ${start}, ${history}, 'press-op40'),
    ('other', ${order}, ${serial}, 'robot-pack', 'good', ${middle}, '[]', 'gap'),
    (${run}, ${order}, ${serial}, 'robot-pack', 'good', ${end}, '[]', 'gap')`;
  await db`INSERT INTO ops_quality_audits VALUES
    (${run}, ${serial}, ${start}, ${middle}, 40.01, 39.98, 40.02),
    (${run}, ${serial}, ${middle}, ${end}, 41, 39.98, 40.02)`;
  await db`INSERT INTO kpi_energy VALUES (${start}, 42.000001, 30.75, 11.25, NULL)`;
  const bundle = await exportBundle(db, [run, start, end]);
  const { sensor_history, ops_parts, ops_quality_audits } = bundle.observations;
  expect(sensor_history.find((s) => s.tag === "header_pressure")).toMatchObject({
    unit: "bar",
    rows: [
      { time: start, value: 0 },
      { time: middle, value: null },
    ],
    gaps: [
      { after: start, before: middle },
      { after: middle, before: end },
    ],
  });
  expect(ops_parts.rows).toHaveLength(1);
  expect(ops_parts.rows[0]).toMatchObject({
    product: "DET-A",
    revision: "A1",
    lot_seq: 1,
    material: "4140",
    quantity: 400,
    planned_at: start,
    accepted_at: start,
    previous_state: "press-op40",
  });
  expect(ops_parts.rows[0]?.inspection?.readings).toEqual([{ measured: 40.001 }]);
  expect(ops_quality_audits.rows.map((r) => r.measured_mm)).toEqual([40.01]);
  expect(bundle.power.rows[0]).toMatchObject({
    kw_plant: 42,
    kw_production: 30.75,
    kw_vfd_001: null,
    coverage: "partial",
  });
  expect(bundle).not.toHaveProperty("edge");
  expect(JSON.stringify(bundle)).not.toContain("private");
});

test("preserves unresolved genealogy even for good pack receipts on accepted orders", async () => {
  await using db = await fixture();
  const order = `DET-${run}-1`;
  await db`INSERT INTO ops_orders VALUES (${run}, ${order}, 'DET-A', 'A1', ${start}, 'private', ${start}, 1, '4140', 400)`;
  await db`INSERT INTO ops_parts VALUES
    (${run}, ${order}, ${`${run}:2`}, 'robot-pack', 'good', ${middle}, '[]', 'gap')`;
  const { observations } = await exportBundle(db, [run, start, end]);
  expect(observations.ops_parts.rows[0]).toMatchObject({
    accepted_at: start,
    station: "robot-pack",
    disposition: "good",
    previous_state: "gap",
  });
});

test("counts missed periodic samples from the inclusive start, not at the exclusive end", async () => {
  await using db = await fixture();
  const first = "2026-01-01T00:00:03.000Z";
  const last = "2026-01-01T00:00:07.000Z";
  await db`INSERT INTO sensor_history VALUES
    (${first}, 'compressor-001', 'header_pressure', 7),
    (${last}, 'compressor-001', 'header_pressure', 6)`;
  const { observations } = await exportBundle(db, [run, start, end]);
  expect(observations.sensor_history.find((s) => s.tag === "header_pressure")?.gaps).toEqual([
    { after: start, before: first },
    { after: first, before: last },
  ]);
  const at45 = "2026-01-01T00:00:45.000Z";
  const at90 = "2026-01-01T00:01:30.000Z";
  const at135 = "2026-01-01T00:02:15.000Z";
  await db`UPDATE ops_runs SET ended_at = ${at135}`;
  await db`INSERT INTO kpi_energy VALUES (${at45}, 8, 6, 2, 1), (${at90}, 9, 7, 2, 1)`;
  const { power } = await exportBundle(db, [run, start, at135]);
  expect(power.gaps).toEqual([{ after: start, before: at45 }]);
});

test("unchanged OPC UA tags have no implied delivery schedule or outage", async () => {
  await using db = await fixture();
  const until = "2026-01-01T00:00:45.000Z";
  await db`UPDATE ops_runs SET ended_at = ${until}`;
  await db`INSERT INTO sensor_history VALUES (${start}, 'cnc-op10', 'vibration_x', 1.000001),
    ('2026-01-01T00:00:20.000Z', 'cnc-op10', 'vibration_x', 1.2)`;
  const { observations } = await exportBundle(db, [run, start, until]);
  const op10 = observations.sensor_history.filter((s) => s.asset === "cnc-op10");
  expect(op10).toHaveLength(4);
  for (const tag of op10)
    expect(tag).toMatchObject({ update: "on-change", expectedMs: null, gaps: [] });
  expect(op10.find((s) => s.tag === "vibration_x")?.rows[0]?.value).toBe(1.000001);
});

test("Edge adds only in-window rolling results and confirmed Detroit correlations", async () => {
  await using db = await fixture();
  await db`CREATE TABLE kpi_line1_oee(time text, line_oee real, line_availability real, line_performance real, line_quality real)`;
  await db`INSERT INTO kpi_line1_oee VALUES (${start}, .72, .9, .8, 1.000001), (${middle}, .000001, 1.000001, NULL, .999999), (${end}, 1, 1, 1, 1)`;
  await db`CREATE TABLE incidents(site text, started_at text, ended_at text, status text, root_asset text, root_signal text, root_value real, summary text, duration_s real, run_id text, uncertainty text)`;
  await db`INSERT INTO incidents VALUES
    ('Detroit', ${start}, ${middle}, 'closed', 'compressor-001', 'header_pressure', 5.8, 'private', 5, ${run}, 'correlation only'),
    ('Detroit', ${start}, ${end}, 'closed', 'compressor-001', 'header_pressure', 5.2, 'private', 10, ${run}, 'correlation only'),
    ('Detroit', ${start}, ${middle}, 'closed', 'compressor-001', 'private', 4, 'private', 5, ${run}, 'correlation only'),
    ('other', ${start}, ${middle}, 'closed', 'compressor-001', 'header_pressure', 4, 'private', 5, ${run}, 'correlation only'),
    ('Detroit', ${start}, ${middle}, 'closed', 'compressor-001', 'header_pressure', 5.1, 'private', 5, ${run}, 'correlation only; missing open'),
    ('Detroit', ${start}, ${middle}, 'closed', 'compressor-001', 'header_pressure', 5.4, 'private', 5, 'other', 'correlation only'),
    ('Detroit', ${start}, ${middle}, 'unknown', 'compressor-001', 'header_pressure', 5.5, 'private', NULL, ${run}, 'correlation only; interrupted observation')`;
  const reader = new Proxy(db, {
    async apply(target, self, args) {
      const [strings, ...values] = args;
      const query = strings.join("?");
      if (!query.includes("ops_incidents(")) return Reflect.apply(target, self, args);
      await target`INSERT INTO sensor_history VALUES (${start}, 'compressor-001', 'header_pressure', 5.8)`;
      return target.unsafe(query.replace(/ops_incidents\([^)]+\)/, "incidents"), values.slice(3));
    },
  });
  const result = await exportBundle(reader, [run, start, end, "--edge"]);
  expect(result.edge?.kpi_line1_oee.rows).toEqual([
    { time: start, line_oee: 0.72, line_availability: 0.9, line_performance: 0.8, line_quality: 1 },
    {
      time: middle,
      line_oee: 0,
      line_availability: 1,
      line_performance: null,
      line_quality: 0.999999,
    },
  ]);
  expect(result.edge?.forecast).toEqual({
    status: "suppressed",
    reason: "No validated forecast available.",
  });
  expect(result.edge?.correlations.rows.map((r) => r.root_value)).toEqual([5.8]);
  expect(result.edge?.correlations.rows[0]?.uncertainty).toBe("correlation only");
  expect(JSON.stringify(result)).not.toContain("private");
  const dir = await mkdtemp(join(tmpdir(), "detroit-evidence-"));
  try {
    const args = [run, start, end, "--pair", dir];
    await exportBundle(reader, args);
    const blind = await Bun.file(join(dir, "observations.json")).json();
    const assisted = await Bun.file(join(dir, "comparison.json")).json();
    const { edge, ...base } = assisted;
    expect(edge).toEqual(result.edge);
    expect(blind.observations.sensor_history).toContainEqual(
      expect.objectContaining({
        tag: "header_pressure",
        rows: [{ time: start, value: 5.8 }],
      }),
    );
    expect(blind).toEqual(base);
    await expect(exportBundle(reader, args)).rejects.toThrow("new");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("caps individual channels deterministically without reporting truncation as an outage", async () => {
  await using db = await fixture();
  await db`WITH RECURSIVE n(i) AS (SELECT 2001 UNION ALL SELECT i-1 FROM n WHERE i > 1)
    INSERT INTO sensor_history SELECT ${start}, 'chiller-001', 'supply_temp', i FROM n`;
  const result = await exportBundle(db, [run, start, end]);
  const temps = result.observations.sensor_history.find((s) => s.tag === "supply_temp");
  expect(temps?.truncated).toBe(true);
  expect(temps?.rows.at(-1)?.value).toBe(2000);
  expect(temps?.gaps).toEqual([]);
  expect(result.power.gaps).toEqual([{ after: start, before: end }]);
});

test("refuses ambiguous, out-of-run and unbounded windows", async () => {
  await using db = new SQL("sqlite://:memory:");
  await db`CREATE TABLE ops_runs(run_id text, started_at text, ended_at text)`;
  await db`INSERT INTO ops_runs VALUES (${run}, ${start}, ${end}), (NULL, ${end}, NULL)`;
  for (const [from, to] of [
    [start, start],
    [start, "2026-01-01T01:00:00Z"],
    ["2026-01-01", end],
  ] as const) {
    await expect(exportBundle(db, [run, from, to])).rejects.toThrow("window");
  }
  await expect(exportBundle(db, [run, start, "2026-01-01T00:00:10.001Z"])).rejects.toThrow("run");
});
