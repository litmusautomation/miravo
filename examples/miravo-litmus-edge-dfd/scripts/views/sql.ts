import { bind, defaults, equipment, resolvedRunVariable, resolveRun, sqlString } from "./model.ts";

const equipmentRows = equipment
  .map((row, index) => `(${row.map(sqlString).join(", ")}, ${index + 1})`)
  .join(",\n  ");

const context = `WITH input AS (
  SELECT ${bind("run")} AS pick, ${bind(resolvedRunVariable)} AS resolved,
         ${bind("shift")} AS shift, ${bind("asset")} AS asset, ${bind("serial")} AS serial,
         $__timeFrom()::timestamptz AS from_at, least($__timeTo()::timestamptz, now()) AS to_at
), selected AS MATERIALIZED (
  SELECT r.run_id, r.started_at AS run_start, r.ended_at AS run_end, i.*,
         greatest(i.from_at, r.started_at) AS lo, least(i.to_at, r.ended_at) AS hi
  FROM input i JOIN public.ops_runs r ON r.run_id = i.resolved
  WHERE (i.pick = ${sqlString(defaults.run)} AND i.resolved = ${resolveRun("i.pick", "i.to_at")}
      OR i.pick = i.resolved)
    AND greatest(i.from_at, r.started_at) < least(i.to_at, r.ended_at)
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
FROM selected s CROSS JOIN LATERAL public.ops_period(s.run_id, s.lo, s.hi, s.shift) p`);

export const routes = `, routes AS MATERIALIZED (
  SELECT r.*, e.name, e.position FROM selected s
  CROSS JOIN LATERAL public.ops_routes(s.run_id, s.lo, s.hi, s.shift) r
  JOIN equipment e ON e.asset = r.asset
  WHERE s.asset = '*' OR r.asset = s.asset
)`;

export const stops = `, stops AS MATERIALIZED (
  SELECT d.*, e.tag, e.name, greatest(d.clipped_start, w.starts_at) AS span_start,
         CASE WHEN d.clipped_end IS NOT NULL THEN least(d.clipped_end, w.ends_at) END AS span_end,
         w.ends_at AS window_end
  FROM selected s CROSS JOIN LATERAL public.ops_downtime(s.run_id, s.lo, s.hi) d
  LEFT JOIN equipment e ON e.asset = d.station
  JOIN windows w ON d.clipped_start < w.ends_at AND (d.clipped_end IS NULL OR d.clipped_end > w.starts_at)
  WHERE (s.asset = '*' OR d.station = s.asset)
)`;

export const incidentWindow = `, incident_window AS (
  SELECT i.*, ARRAY(
    SELECT DISTINCT captures[1]
    FROM regexp_matches(i.affected_assets, '(?:^|[,;])\\s*([a-z0-9-]+)\\s*(?:\\([^)]*\\)\\s*)?(?=[,;]|$)', 'g') AS matches(captures)
  ) AS affected_ids
  FROM selected s CROSS JOIN LATERAL public.ops_incidents(s.run_id, s.lo, s.hi) i
  WHERE EXISTS (SELECT FROM windows w WHERE i.started_at < w.ends_at
                AND (i.started_at >= w.starts_at OR coalesce(i.ended_at, s.hi) > w.starts_at))
), incidents AS (
  SELECT i.* FROM incident_window i CROSS JOIN selected s
  WHERE s.asset IN ('*', i.root_asset) OR s.asset = ANY(i.affected_ids)
)`;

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
  SELECT lo, hi, make_interval(secs => greatest(${cadence}, ceil(extract(epoch FROM hi - lo) / 240))) AS step
  FROM selected
), data AS (
  SELECT date_bin(b.step, h.time, b.lo) AS time,
    ${aggregate}
  FROM selected s CROSS JOIN bucket b CROSS JOIN windows w
  JOIN public.${view} h ON h.time >= w.starts_at AND h.time < w.ends_at
  ${where ? `WHERE ${where}` : ""}
  GROUP BY 1
)
SELECT t.time AS "time", ${fields.map(({ label }) => `d."${label}"`).join(", ")}
FROM bucket b CROSS JOIN LATERAL generate_series(b.lo, b.hi, b.step) AS t(time)
LEFT JOIN data d USING (time)
WHERE t.time < b.hi
ORDER BY t.time`);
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
