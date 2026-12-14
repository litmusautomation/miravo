import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SQL } from "bun";
import { z } from "zod";

const usage = `Usage: bun scripts/evidence-bundle.ts RUN_UUID START END [--edge | --pair DIR]
Use UTC ISO instants (e.g. 2026-01-01T10:00:00Z), at most millisecond precision.
Choose a completed [START, END) window of up to 15 minutes within one ops_runs interval.
Set PGHOST, PGPASSWORD (reader), optionally PGPORT (5432). Database: acme, user: acme_reader.
Writes simulated Detroit evidence to stdout. --edge adds rolling OEE and closed correlations.
--pair writes observations.json and comparison.json together in an existing private directory.`;

class InputError extends Error {}

const limit = 2000;
const sensors = [
  ["cnc-op10", "bearing_temp", "degC"],
  ["cnc-op10", "vibration_x", "mm/s"],
  ["cnc-op10", "vibration_y", "mm/s"],
  ["cnc-op10", "vibration_z", "mm/s"],
  ["compressor-001", "header_pressure", "bar"],
  ["compressor-001", "discharge_flow", "cfm"],
  ["compressor-001", "motor_current", "A"],
  ["chiller-001", "supply_temp", "degC"],
  ["chiller-001", "supply_target", "degC"],
] as const;

function instant(input: string) {
  if (!z.iso.datetime().safeParse(input).success || /\.\d{4}/.test(input)) {
    throw new InputError("Invalid window. Use UTC ISO instants with at most milliseconds.");
  }
  return new Date(input).toISOString();
}

function selection(args: string[]) {
  const [run, from, to, flag, directory] = args;
  if (
    !run ||
    !z.uuid().safeParse(run).success ||
    !from ||
    !to ||
    (flag === "--pair"
      ? !directory || args.length !== 5
      : args.length > 4 || (flag !== undefined && flag !== "--edge"))
  ) {
    throw new InputError(usage);
  }
  const start = instant(from);
  const end = instant(to);
  const duration = Date.parse(end) - Date.parse(start);
  if (duration <= 0 || duration > 900000 || Date.parse(end) > Date.now()) {
    throw new InputError("Select a past window longer than zero and at most 15 minutes.");
  }
  return { run, start, end, edge: flag !== undefined, directory };
}

type Window = ReturnType<typeof selection>;
const timestamp = z.coerce.date().transform((date) => date.toISOString());
const value = z.number().nullable();
const edgeQuantity = value.transform((n) => {
  if (n === null) return null;
  const integer = Math.round(n);
  return n === integer + 1e-6 ? integer : n;
});
const count = z.coerce.number().int().positive().nullable();

function page<T>(rows: T[]) {
  return { truncated: rows.length > limit, rows: rows.slice(0, limit) };
}

function series<T extends { time: string }>(rows: T[], { start, end }: Window, expectedMs: number) {
  const result = page(rows);
  const gaps: { after: string; before: string }[] = [];
  const threshold = 3 * expectedMs;
  let last = start;
  for (const [index, row] of result.rows.entries()) {
    const elapsed = Date.parse(row.time) - Date.parse(last);
    if (index === 0 ? elapsed >= threshold : elapsed > threshold)
      gaps.push({ after: last, before: row.time });
    last = row.time;
  }
  if (!result.truncated && (!rows.length || Date.parse(end) - Date.parse(last) > threshold)) {
    gaps.push({ after: last, before: end });
  }
  return { expectedMs, gaps, ...result };
}

async function readings(sql: SQL, window: Window) {
  const result = [];
  for (const [asset, tag, unit] of sensors) {
    const rows = await sql`SELECT time, value FROM sensor_history
      WHERE asset = ${asset} AND tag = ${tag} AND time >= ${window.start} AND time < ${window.end}
      ORDER BY time, value NULLS LAST LIMIT ${limit + 1}`;
    const samples = z.array(z.object({ time: timestamp, value })).parse(rows);
    result.push({
      asset,
      tag,
      unit,
      ...(asset === "cnc-op10"
        ? { update: "on-change", expectedMs: null, gaps: [], ...page(samples) }
        : { update: "periodic", ...series(samples, window, 1000) }),
    });
  }
  return result;
}

const gauge = z.object({
  unit: z.literal("mm"),
  lower: z.number(),
  upper: z.number(),
  readings: z
    .array(z.object({ measured: z.number() }))
    .min(1)
    .max(2),
});

async function production(sql: SQL, { run, start, end }: Window) {
  const serial = z
    .string()
    .regex(/^[a-f0-9-]{36}:[1-9]\d{0,15}$/)
    .startsWith(`${run}:`);
  const parts =
    await sql`SELECT occurred_at, serial_id, p.order_id, station, disposition, previous_state, product, revision,
    lot_seq, material, quantity, planned_at, accepted_at,
    CASE WHEN station = 'conveyor-inspect' THEN history -> -1 ->> 'inspection' END AS inspection
    FROM ops_parts p LEFT JOIN ops_orders o ON o.order_id = p.order_id AND o.run_id = p.run_id
      AND o.planned_at <= o.accepted_at AND o.accepted_at <= p.occurred_at
    WHERE p.run_id = ${run} AND occurred_at >= ${start} AND occurred_at < ${end}
    ORDER BY occurred_at, serial_id, station LIMIT ${limit + 1}`;
  const audits =
    await sql`SELECT measured_at, recorded_at, serial_id, measured_mm, lower_mm, upper_mm
    FROM ops_quality_audits WHERE run_id = ${run} AND measured_at >= ${start} AND measured_at < ${end}
    AND recorded_at < ${end} ORDER BY recorded_at, serial_id, measured_at LIMIT ${limit + 1}`;
  const mm = z.union([z.number(), z.string().regex(/^\d+(\.\d+)?$/)]).pipe(z.coerce.number());
  return {
    ops_parts: page(
      z
        .array(
          z.object({
            occurred_at: timestamp,
            serial_id: serial,
            order_id: z
              .string()
              .regex(/^DET-[a-f0-9-]{36}-[1-9]\d{0,15}$/)
              .startsWith(`DET-${run}-`),
            lot_seq: count,
            quantity: count,
            material: z.enum(["4140", "4340"]).nullable(),
            planned_at: timestamp.nullable(),
            accepted_at: timestamp.nullable(),
            product: z.enum(["DET-A", "DET-B"]).nullable(),
            revision: z.enum(["A1", "B1"]).nullable(),
            station: z.enum([
              "cnc-op10",
              "cnc-op20",
              "robot-transfer",
              "press-op40",
              "conveyor-inspect",
              "robot-pack",
            ]),
            disposition: z.enum(["good", "scrap"]),
            previous_state: z.enum([
              "reserved",
              "cnc-op10",
              "cnc-op20",
              "robot-transfer",
              "press-op40",
              "conveyor-inspect",
              "gap",
            ]),
            inspection: z
              .string()
              .transform((text): unknown => JSON.parse(text))
              .pipe(gauge)
              .nullable(),
          }),
        )
        .parse(parts),
    ),
    ops_quality_audits: page(
      z
        .array(
          z.object({
            measured_at: timestamp,
            recorded_at: timestamp,
            serial_id: serial,
            measured_mm: mm,
            lower_mm: mm,
            upper_mm: mm,
          }),
        )
        .parse(audits),
    ),
  };
}

async function power(sql: SQL, window: Window) {
  const rows = await sql`SELECT time, kw_plant, kw_production, kw_utilities, kw_vfd_001
    FROM kpi_energy WHERE time >= ${window.start} AND time < ${window.end}
    ORDER BY time, kw_plant, kw_production, kw_utilities, kw_vfd_001 LIMIT ${limit + 1}`;
  const samples = z
    .array(
      z.object({
        time: timestamp,
        kw_plant: edgeQuantity,
        kw_production: edgeQuantity,
        kw_utilities: edgeQuantity,
        kw_vfd_001: edgeQuantity,
      }),
    )
    .parse(rows)
    .map((row) => ({
      ...row,
      coverage:
        row.kw_plant === null
          ? "unknown"
          : row.kw_vfd_001 === null || row.kw_production === null || row.kw_utilities === null
            ? "partial"
            : "reported loads",
    }));
  return {
    source:
      "kpi_energy: Edge load estimates, including motor current conversions. Not a utility meter.",
    unit: "kW",
    ...series(samples, window, 15000),
  };
}

async function conclusions(sql: SQL, window: Window) {
  const { run, start, end } = window;
  const kpis = await sql`SELECT time, line_oee, line_availability, line_performance, line_quality
    FROM kpi_line1_oee WHERE time >= ${start} AND time < ${end}
    ORDER BY time, line_oee, line_availability, line_performance, line_quality LIMIT ${limit + 1}`;
  const closed =
    await sql`SELECT started_at, ended_at, root_asset, root_signal, root_value, uncertainty
    FROM ops_incidents(${run}, ${start}, ${end})
    WHERE run_id = ${run} AND site = 'Detroit' AND status = 'closed'
    AND duration_s IS NOT NULL AND uncertainty = 'correlation only'
    AND root_asset = 'compressor-001' AND root_signal = 'header_pressure'
    AND started_at >= ${start} AND ended_at >= started_at AND ended_at < ${end}
    ORDER BY started_at, ended_at, root_value LIMIT ${limit + 1}`;
  return {
    forecast: { status: "suppressed", reason: "No validated forecast available." },
    kpi_line1_oee: {
      basis:
        "Rolling Edge ratios at emission, not period totals. Lookback up to one hour may precede selection; exact start unavailable.",
      ...series(
        z
          .array(
            z.object({
              time: timestamp,
              line_oee: edgeQuantity,
              line_availability: edgeQuantity,
              line_performance: edgeQuantity,
              line_quality: edgeQuantity,
            }),
          )
          .parse(kpis),
        window,
        15000,
      ),
    },
    correlations: {
      basis:
        "Only air-pressure correlations opened and confirmed closed inside the window. Not proof of cause.",
      unit: "bar",
      ...page(
        z
          .array(
            z.object({
              started_at: timestamp,
              ended_at: timestamp,
              root_asset: z.literal("compressor-001"),
              root_signal: z.literal("header_pressure"),
              root_value: value,
              uncertainty: z.literal("correlation only"),
            }),
          )
          .parse(closed),
      ),
    },
  };
}

function json(bundle: unknown) {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

async function writePair(directory: string, blind: unknown, assisted: unknown) {
  const created: string[] = [];
  try {
    for (const [file, bundle] of [
      ["comparison.json", assisted],
      ["observations.json", blind],
    ] as const) {
      const path = join(directory, file);
      await writeFile(path, json(bundle), { flag: "wx", mode: 0o600 });
      created.push(path);
    }
  } catch {
    await Promise.all(created.map((path) => unlink(path)));
    throw new InputError("Could not write evidence. Choose a new writable private directory.");
  }
}

export async function exportBundle(sql: SQL, args: string[]) {
  const window = selection(args);
  const { run, start, end } = window;
  const anchors = await sql`SELECT 1 FROM ops_runs WHERE run_id = ${run} AND started_at <= ${start}
    AND (ended_at IS NULL OR ended_at >= ${end}) LIMIT 2`;
  if (anchors.length !== 1)
    throw new InputError("Choose one unambiguous run and a window within its boundaries.");
  const blind = {
    version: 1,
    origin: "miravo:acme-detroit",
    simulation: true,
    run,
    window: { start, end, clock: "UTC [start,end)" },
    coverage: {
      assignment:
        "Edge observations by ops_runs interval; receipts and audits by run ID. Ingestion time unavailable except audit recording time.",
      production:
        "Station receipts in occurrence order with accepted order context from ops_orders. Quantity is ordered pieces, not output. Gauge attempts in order at inspection. A previous_state of gap means unresolved genealogy even for a good receipt. Not proof of shipment or complete genealogy.",
      sampling:
        "Earliest rows per series or event list. Periodic gaps mark three missed nominal intervals or an empty series. On-change history records no keepalives; silence means no recorded change, not known health or loss. Null means unknown, not zero. Missing data does not prove a stop.",
      limit,
    },
    observations: {
      sensor_history: await readings(sql, window),
      ...(await production(sql, window)),
    },
    power: await power(sql, window),
  };
  const bundle = { ...blind, ...(window.edge ? { edge: await conclusions(sql, window) } : {}) };
  if (window.directory) await writePair(window.directory, blind, bundle);
  return bundle;
}

async function main(args: string[]) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(usage);
    return;
  }
  const { directory } = selection(args);
  const { PGHOST, PGPASSWORD, PGPORT } = Bun.env;
  const port = Number(PGPORT ?? 5432);
  if (!PGHOST || !PGPASSWORD || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new InputError(
      "Set PGHOST, PGPASSWORD for acme_reader and a valid PGPORT (default 5432).",
    );
  }
  await using db = new SQL({
    adapter: "postgres",
    hostname: PGHOST,
    port,
    username: "acme_reader",
    password: PGPASSWORD,
    database: "acme",
    max: 1,
    connectionTimeout: 5,
  });
  const bundle = await db.begin("isolation level repeatable read, read only", async (tx) => {
    await tx`SET LOCAL search_path = pg_catalog, public`;
    await tx`SET LOCAL statement_timeout = '10s'`;
    const [identity] =
      await tx`SELECT current_user = 'acme_reader' AND current_database() = 'acme' AS ok`;
    if (!identity?.ok) throw new InputError("Connect as acme_reader to the acme database.");
    return exportBundle(tx, args);
  });
  if (!directory) await Bun.write(Bun.stdout, json(bundle));
}

if (import.meta.path === Bun.main) {
  try {
    await main(Bun.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof InputError
        ? error.message
        : "Export failed. Check the reader connection, installed Detroit views and observation formats.",
    );
    process.exitCode = 1;
  }
}
