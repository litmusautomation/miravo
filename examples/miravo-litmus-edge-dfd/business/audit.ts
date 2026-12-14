import { SQL } from "bun";

async function audit(args: string[]) {
  const [run, serial, id, mm, at] = args;
  if (
    args.length !== 5 ||
    !run ||
    !serial ||
    !id ||
    !mm ||
    !at ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(run) ||
    !serial.startsWith(`${run}:`) ||
    !/^[1-9]\d{0,15}$/.test(serial.slice(37)) ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(id) ||
    !/^(?:0|[1-9]\d{0,3})(?:\.\d{1,9})?$/.test(mm) ||
    Number(mm) <= 0 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) ||
    !Number.isFinite(Date.parse(at)) ||
    new Date(at).toISOString() !== at
  ) {
    throw new Error(
      "Use bun audit.ts RUN_UUID RUN_UUID:SERIAL_NUMBER TRACE_ID POSITIVE_MM YYYY-MM-DDTHH:mm:ss.sssZ",
    );
  }
  const { PGHOST, PGUSER, PGDATABASE, PGPASSWORD } = Bun.env;
  if (!PGHOST || !PGPASSWORD || PGUSER !== "detroit_business" || PGDATABASE !== "acme") {
    throw new Error("Run inside the Detroit business service with its PostgreSQL settings.");
  }
  const sql = new SQL({
    adapter: "postgres",
    hostname: PGHOST,
    username: PGUSER,
    password: PGPASSWORD,
    database: PGDATABASE,
    max: 1,
    connectionTimeout: 5,
  });
  try {
    const result = await sql.begin(async (tx) => {
      await tx`SET LOCAL statement_timeout = '5s'`;
      const inserted =
        await tx`INSERT INTO business_quality_audits(run_id,serial_id,audit_id,measured_mm,measured_at)
        VALUES (${run},${serial},${id},${mm}::numeric,${at}::timestamptz)
        ON CONFLICT DO NOTHING RETURNING audit_id`;
      const [row] =
        await tx`SELECT audit_id, recorded_at, measured_mm NOT BETWEEN lower_mm AND upper_mm AS escaped
        FROM business_quality_audits WHERE audit_id=${id} AND run_id=${run} AND serial_id=${serial}
        AND measured_mm=${mm}::numeric AND measured_at=${at}::timestamptz`;
      if (!row)
        throw new Error(
          "Conflicting trace ID or serial measurement time. Check the original gauge record.",
        );
      return { ...row, replay: !inserted.length };
    });
    console.log(JSON.stringify(result));
  } finally {
    await sql.close();
  }
}

try {
  await audit(Bun.argv.slice(2));
} catch (error) {
  console.error(
    "Check the accepted inspection and later non-future UTC reading.",
    error instanceof Error ? error.message : "Audit failed.",
  );
  process.exitCode = 1;
}
