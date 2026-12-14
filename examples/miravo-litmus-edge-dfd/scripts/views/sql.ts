import { bind, equipment, resolvedRunVariable, sqlString } from "./model.ts";

const equipmentRows = equipment
  .map((row, index) => `(${row.map(sqlString).join(", ")}, ${index + 1})`)
  .join(",\n  ");

export const runContext = `WITH input AS (
  SELECT ${bind(resolvedRunVariable)} AS resolved,
         ${bind("shift")} AS shift, ${bind("asset")} AS asset, ${bind("serial")} AS serial,
         $__timeFrom()::timestamptz AS from_at, least($__timeTo()::timestamptz, now()) AS to_at
), selected AS MATERIALIZED (
  SELECT r.run_id, i.shift, i.asset, i.from_at, i.to_at,
         CASE WHEN i.serial LIKE '%:%' AND substr(i.serial, 1, length(r.run_id) + 1) <> r.run_id || ':'
              THEN '' ELSE i.serial END AS serial,
         greatest(i.from_at, r.started_at) AS lo, least(i.to_at, r.ended_at) AS hi
  FROM input i JOIN public.ops_runs r ON r.run_id = i.resolved
  WHERE r.started_at < i.to_at AND i.from_at < i.to_at`;

const context = `${runContext}
    AND (r.ended_at IS NULL OR i.from_at < r.ended_at)
), equipment(asset, tag, name, position) AS (VALUES
  ${equipmentRows}
), windows AS MATERIALIZED (
  SELECT w.* FROM selected s CROSS JOIN LATERAL public.ops_shifts(s.run_id, s.lo, s.hi, s.shift) w
)`;

export function scoped(body: string) {
  return `${context}\n${body}`;
}

export const period = (fields: string) =>
  scoped(`SELECT ${fields}
FROM selected s CROSS JOIN LATERAL public.ops_period(s.run_id, s.lo, s.hi, s.shift) p
WHERE EXISTS (SELECT 1 FROM windows)`);

export const routes = `, routes AS MATERIALIZED (
  SELECT r.*, e.name, e.position FROM selected s
  CROSS JOIN LATERAL public.ops_routes(s.run_id, s.lo, s.hi, s.shift) r
  JOIN equipment e ON e.asset = r.asset
  WHERE EXISTS (SELECT 1 FROM windows) AND (s.asset = '*' OR r.asset = s.asset)
)`;

function stationWindows(related = "") {
  return `, stops AS MATERIALIZED (
  SELECT d.*, e.tag, e.name, d.clipped_start AS span_start,
         CASE WHEN d.clipped_end IS NOT NULL THEN least(d.clipped_end, w.ends_at) END AS span_end
  FROM selected s CROSS JOIN windows w
  CROSS JOIN LATERAL public.ops_downtime(s.run_id, w.starts_at, s.to_at) d
  LEFT JOIN equipment e ON e.asset = d.station
  WHERE d.clipped_start < w.ends_at AND (s.asset = '*' OR d.station = s.asset${related})
)`;
}

export const stops = stationWindows();

const incidentSlices = `, incident_slices AS MATERIALIZED (
  SELECT i.*, w.starts_at AS window_start, ARRAY(
    SELECT DISTINCT captures[1]
    FROM regexp_matches(i.affected_assets, '(?:^|[,;])\\s*([a-z0-9-]+)\\s*(?:\\([^)]*\\)\\s*)?(?=[,;]|$)', 'g') AS matches(captures)
  ) AS affected_ids
  FROM selected s CROSS JOIN windows w
  CROSS JOIN LATERAL public.ops_incidents(s.run_id, w.starts_at, s.to_at) i
  WHERE i.started_at < w.ends_at
)`;

export const incidentWindow = `${incidentSlices}, incidents AS (
  SELECT DISTINCT ON (i.site, i.event_id, i.started_at) i.* FROM incident_slices i CROSS JOIN selected s
  WHERE s.asset IN ('*', i.root_asset) OR s.asset = ANY(i.affected_ids)
  ORDER BY i.site, i.event_id, i.started_at, i.window_start
)`;

export const symptoms =
  incidentSlices +
  stationWindows(` OR EXISTS (
    SELECT 1 FROM incident_slices i
    WHERE i.window_start = w.starts_at AND i.root_asset = s.asset AND d.station = ANY(i.affected_ids)
      AND CASE WHEN i.ended_at IS NOT NULL THEN i.ended_at > d.clipped_start
               WHEN i.status = 'open' OR i.started_at >= d.clipped_start THEN true
               ELSE EXISTS (SELECT 1 FROM public.ops_incidents(s.run_id, d.clipped_start, s.to_at) x
                            WHERE x.event_id = i.event_id AND x.started_at = i.started_at) END
      AND CASE WHEN d.ended_at IS NOT NULL THEN d.ended_at > i.started_at
               WHEN d.status = 'open' OR d.started_at >= i.started_at THEN true
               ELSE EXISTS (SELECT 1 FROM public.ops_downtime(s.run_id, i.started_at, s.to_at) x
                            WHERE x.event_id = d.event_id AND x.started_at = d.started_at) END
  )`);

export const runRegister = scoped(`SELECT r.started_at AS "Run started",
       CASE WHEN r.ended_at < i.to_at THEN r.ended_at END AS "Run ended",
       r.run_id AS "Run ID", CASE WHEN r.run_id = s.run_id THEN 'Selected' END AS "Selection"
FROM input i JOIN public.ops_runs r ON r.started_at < i.to_at AND coalesce(r.ended_at > i.from_at, true)
LEFT JOIN selected s ON true
WHERE r.run_id IS NOT NULL
ORDER BY r.started_at DESC LIMIT 200`);

interface Measure {
  readonly column: string;
  readonly label: string;
  readonly asset?: string;
  readonly method?: "avg" | "max";
}

interface Trend {
  readonly view: string;
  readonly fields: readonly Measure[];
  readonly cadence: number;
  readonly where?: string;
}

export function trend({ view, fields, cadence, where }: Trend) {
  const aggregate = fields
    .map(({ label, column, asset, method = "avg" }) => {
      const filter = asset
        ? ` FILTER (WHERE (s.asset = '*' OR s.asset = ${sqlString(asset)}))`
        : "";
      return `${method}(${column})${filter} AS "${label}"`;
    })
    .join(",\n    ");
  return scoped(`, bucket AS (
  SELECT w.starts_at AS lo, w.ends_at AS hi, lead(w.starts_at) OVER (ORDER BY w.starts_at) AS next_lo,
         make_interval(secs => greatest(${cadence}, ceil(extract(epoch FROM s.hi - s.lo) / 240))) AS step
  FROM selected s CROSS JOIN windows w
), data AS (
  SELECT date_bin(b.step, h.time, b.lo) AS time,
    ${aggregate}
  FROM selected s CROSS JOIN bucket b
  JOIN public.${view} h ON h.time >= b.lo AND h.time < b.hi
  ${where ? `WHERE ${where}` : ""}
  GROUP BY 1
), grid AS (
  SELECT t.time AS time FROM bucket b CROSS JOIN LATERAL generate_series(b.lo, b.hi, b.step) AS t(time)
  WHERE t.time < b.hi
  UNION ALL SELECT hi FROM bucket WHERE hi < next_lo
)
SELECT g.time AS "time", ${fields.map(({ label }) => `d."${label}"`).join(", ")}
FROM grid g LEFT JOIN data d ON d.time = g.time
ORDER BY g.time`);
}

interface Signal {
  readonly tag: string;
  readonly label: string;
}

export function sensors(
  asset: string,
  signals: readonly Signal[],
  related: readonly string[] = [],
) {
  return trend({
    view: "sensor_history",
    cadence: 2,
    where: `s.asset IN (${["*", asset, ...related].map(sqlString).join(", ")})
      AND h.asset = ${sqlString(asset)} AND h.tag IN (${signals.map(({ tag }) => sqlString(tag)).join(", ")})`,
    fields: signals.map(({ tag, label }) => ({
      column: `CASE WHEN h.tag = ${sqlString(tag)} THEN h.value END`,
      label,
    })),
  });
}
