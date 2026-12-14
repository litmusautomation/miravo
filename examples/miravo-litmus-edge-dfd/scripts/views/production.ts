import { cellValue, color, equipment, sqlString, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { period, routes, runRegister, scoped, stops, trend } from "./sql.ts";

const stationFields = equipment.slice(0, 6).map(
  ([asset, tag]) =>
    `(array_agg(d.category ORDER BY (d.category = 'down_unplanned') DESC, d.span_start DESC)
    FILTER (WHERE d.station = ${sqlString(asset)}))[1] AS "${tag}"`,
);

const routeQuality = "('fresh', 'recent')";

const stationEvidence = scoped(`${routes}${stops}
SELECT r.display_tag AS "Station",
  CASE WHEN coalesce(r.quality, 'unknown') NOT IN ${routeQuality} THEN 'unknown'
       WHEN d.category IS NOT NULL THEN d.category WHEN seen.at IS NOT NULL THEN 'receipt_seen'
       ELSE 'unknown' END AS "Station evidence",
  r.age_s AS "Age", r.quality AS "Delivery", seen.at AS "Recent receipt",
  r.name AS "Equipment", r.asset AS "Asset ID"
FROM routes r CROSS JOIN selected s
LEFT JOIN LATERAL (
  SELECT st.category FROM stops st
  WHERE st.station = r.asset AND st.status = 'open' AND st.window_end = s.hi
  ORDER BY (st.category = 'down_unplanned') DESC, st.started_at DESC LIMIT 1
) d ON true
LEFT JOIN LATERAL (
  SELECT max(p.occurred_at) AS at FROM public.ops_parts p JOIN windows w ON w.ends_at = s.hi
  WHERE p.run_id = s.run_id AND p.station = r.asset
    AND p.occurred_at >= greatest(w.starts_at, s.hi - interval '2 minutes') AND p.occurred_at < s.hi
) seen ON true
WHERE r.position <= 6 ORDER BY r.position`);

const reason = scoped(`${stops}, reasons AS (
  SELECT station, reason, range_agg(tstzrange(span_start, span_end, '[)')) AS ranges
  FROM stops WHERE category = 'down_unplanned' AND span_start < span_end AND station IS NOT NULL
  GROUP BY station, reason
)
SELECT replace(coalesce(reason, 'unclassified'), '_', ' ') AS "Reason",
       sum(extract(epoch FROM upper(span) - lower(span)))::double precision AS "Station time"
FROM reasons CROSS JOIN LATERAL unnest(ranges) AS r(span)
GROUP BY reason ORDER BY "Station time" DESC LIMIT 8`);

const timeline = scoped(`${stops}, recent AS MATERIALIZED (
  SELECT * FROM stops WHERE span_start < span_end AND station IS NOT NULL
  ORDER BY span_start DESC, station, event_id LIMIT 180
), boundaries AS (
  SELECT span_start AS at FROM recent UNION SELECT span_end FROM recent
), slices AS (
  SELECT at, lead(at) OVER (ORDER BY at) AS until FROM boundaries
)
SELECT t.at AS "time", t.until AS "timeEnd", ${stationFields.join(",\n  ")}
FROM slices t LEFT JOIN recent d ON d.span_start <= t.at AND d.span_end > t.at
WHERE t.until IS NOT NULL GROUP BY t.at, t.until ORDER BY t.at`);

const stopLog = scoped(`${stops}
SELECT span_start AS "Window start", span_end AS "Window end", coalesce(tag, station) AS "Station",
       category AS "State", replace(reason, '_', ' ') AS "Reason",
       extract(epoch FROM span_end - span_start)::double precision AS "Duration",
       status AS "At range end", uncertainty AS "Evidence note", station AS "Asset ID"
FROM stops ORDER BY span_start DESC, station, event_id LIMIT 200`);

const activeIncidents =
  scoped(`SELECT i.started_at AS "First observation", e.tag AS "Candidate source",
       i.root_signal AS "Signal", i.summary AS "Edge finding", i.root_asset AS "Asset ID"
FROM selected s CROSS JOIN LATERAL public.ops_incidents(s.run_id, s.lo, s.hi) i
LEFT JOIN equipment e ON e.asset = i.root_asset
WHERE i.status = 'open' AND EXISTS (SELECT FROM windows WHERE ends_at = s.hi)
  AND (s.asset = '*' OR i.root_asset = s.asset OR s.asset = ANY(regexp_split_to_array(i.affected_assets, '\\s*[,;]\\s*')))
ORDER BY i.started_at DESC LIMIT 30`);

const rollingOee = trend({
  view: "kpi_line1_oee",
  cadence: 15,
  fields: [
    { column: "h.line_oee", label: "OEE" },
    { column: "h.line_availability", label: "Availability" },
    { column: "h.line_performance", label: "Performance" },
    { column: "h.line_quality", label: "Quality" },
  ],
});

const oeeFields = [
  field("Availability", { color: tone(color.measure) }),
  field("Performance", { color: tone(color.accent) }),
  field("Quality", { color: tone(color.compare) }),
  field("OEE", { color: tone(color.good) }),
];

const floorReadout =
  scoped(`SELECT p.good AS "Good packs", p.target_parts AS "Plan", p.oee AS "OEE",
       extract(epoch FROM s.hi - p.last_seen)::double precision AS "Evidence age",
       CASE WHEN s.run_id IS NULL THEN 'No run in range' ELSE p.state END AS "Coverage"
FROM input i LEFT JOIN selected s ON true
LEFT JOIN LATERAL public.ops_period(s.run_id, s.lo, s.hi, s.shift) p ON true`);
const time = (name: string) => field(name, { unit: units.instant });
const duration = (name: string) => field(name, { unit: units.seconds });

export const floor = dashboard(
  "floor",
  "Check good output, then separate physical constraints from missing observations.",
  [
    panel("stat", {
      width: 24,
      height: 5,
      title: "Line 01 / period readout",
      sql: floorReadout,
      nullText: "Unknown",
      description:
        "Line totals for the selected run, range and shift. Good packs are verified terminal dispositions; plan is the accepted-order target. OEE is availability × performance × quality. Evidence age is the age of the newest line observation at the selected end; this does not certify individual devices.",
      fields: [
        field("Good packs", { unit: units.parts, decimals: 0, color: tone(color.good) }),
        field("Plan", { unit: units.parts, decimals: 0, color: tone(color.plan) }),
        field("OEE", { unit: units.percent, decimals: 1 }),
        duration("Evidence age"),
        status("Coverage"),
      ],
      links: ["production", "quality", "routes"],
    }),
    panel("table", {
      width: 14,
      height: 9,
      title: "Line 01 / station evidence",
      sql: stationEvidence,
      description:
        "In process order. A current stop category needs an open physical event and recent SQL delivery. A recent receipt means a piece was recorded within two minutes of the range end; it does not certify that the station is still running. Missing delivery leaves state unknown.",
      fields: [
        status("Station evidence"),
        status("Delivery"),
        duration("Age"),
        time("Recent receipt"),
        field("Asset ID", { links: [viewLink("routes", { asset: cellValue })] }),
      ],
      links: ["production", "routes"],
    }),
    panel("table", {
      width: 10,
      height: 9,
      title: "Unclosed incident evidence",
      sql: activeIncidents,
      description:
        "Open correlations as of the selected end. No rows means no matching open record was delivered, not that the line is healthy. A candidate source is not a confirmed cause.",
      fields: [
        time("First observation"),
        field("Asset ID", { links: [viewLink("incidents", { asset: cellValue })] }),
      ],
      links: ["incidents"],
    }),
    panel("timeseries", {
      width: 15,
      title: "Edge rolling effectiveness",
      unit: units.percent,
      decimals: 1,
      sql: rollingOee,
      fields: oeeFields,
      description:
        "Bucket means of Edge's rolling 60-minute OEE and factors, shown as reported. A rolling sample can include time before the selected range; gaps show no numeric samples. Not a period total.",
      links: ["production"],
    }),
    panel("table", {
      width: 9,
      title: "Runs in range",
      sql: runRegister,
      description:
        "Pick a run ID to pin this window to one run. Latest follows the boundary at the selected end; no run is carried forward into an empty window.",
      fields: [
        time("Run started"),
        time("Run ended"),
        field("Run ID", { links: [viewLink("floor", { run: cellValue })] }),
      ],
    }),
  ],
);

export const production = dashboard(
  "production",
  "Rank verified stop losses, then read the station timeline before assigning a cause.",
  [
    panel("stat", {
      width: 24,
      height: 5,
      title: "Period effectiveness and lost time",
      unit: units.percent,
      decimals: 1,
      nullText: "Unknown",
      sql: period(`p.availability AS "Availability", p.performance AS "Performance", p.quality AS "Quality",
       p.oee AS "OEE", p.planned_s AS "Planned time", p.downtime_s AS "Unplanned loss"`),
      description:
        "Availability is planned time less unioned line loss divided by planned time. Performance is ideal time for total output divided by run time. Quality is good / total. Multiply the factors for OEE. Planned time excludes physical breaks, and overlapping station stops count once for the line.",
      fields: [
        ...oeeFields,
        field("Planned time", { unit: units.seconds, color: tone(color.plan) }),
        field("Unplanned loss", { unit: units.seconds, color: tone(color.bad) }),
      ],
    }),
    panel("state-timeline", {
      width: 16,
      height: 10,
      title: "Verified station intervals",
      sql: timeline,
      description:
        "Newest 180 confirmed station intervals clipped to run, range and shift. Red is unplanned; amber is blocked or starved; blue is planned. Gaps are unclassified, including outages. Unconfirmed durations are not painted as stops.",
      links: ["routes"],
    }),
    panel("barchart", {
      width: 8,
      height: 10,
      title: "Unplanned time by reason",
      unit: units.seconds,
      sql: reason,
      description:
        "Top eight reasons by station-time across clipped and verified intervals. Overlap within each station/reason is unioned. Bars are not additive line loss. Unconfirmed durations are excluded.",
      fields: [field("Station time", { color: tone(color.bad) })],
    }),
    panel("table", {
      width: 24,
      title: "Stop register",
      sql: stopLog,
      description:
        "Newest 200 intersections with selected Detroit shifts. Start is inclusive, end exclusive. An open or contradictory transition may not have a verified duration.",
      fields: [
        time("Window start"),
        time("Window end"),
        duration("Duration"),
        status("State"),
        status("At range end"),
        field("Asset ID", { links: [viewLink("incidents", { asset: cellValue })] }),
      ],
      links: ["incidents"],
    }),
    panel("stat", {
      width: 10,
      title: "Recorded material and dispositions",
      unit: units.parts,
      decimals: 0,
      sql: period(`p.started AS "First receipts", p.good AS "Good packs", p.scrap AS "Scrap"`),
      description:
        "Line-wide verified first-station receipts and terminal dispositions in the selected period. They need not balance in this window: work can cross its boundaries.",
      links: ["quality", "executive"],
    }),
    panel("timeseries", {
      width: 14,
      title: "Edge rolling OEE and factors",
      unit: units.percent,
      decimals: 1,
      sql: rollingOee,
      fields: oeeFields,
      description:
        "Means of 60-minute rolling Edge samples. Individual points can include production before the selected period. Missing bins remain gaps.",
    }),
  ],
);
