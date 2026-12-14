import {
  assetCell,
  cellValue,
  color,
  equipment,
  sqlString,
  states,
  units,
  viewLink,
} from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { incidentWindow, period, routes, runRegister, scoped, stops, trend } from "./sql.ts";

const stationFields = equipment.slice(0, 6).map(
  ([asset, tag]) =>
    `(array_agg(d.category ORDER BY (d.category = 'down_unplanned') DESC, d.span_start DESC)
    FILTER (WHERE d.station = ${sqlString(asset)}))[1] AS "${tag}"`,
);

const routeQuality = "('fresh', 'recent')";

const shiftEnd = "(SELECT max(ends_at) FROM windows)";

const stationEvidence = (first = 1, last = 6) =>
  scoped(`${routes}, current_stops AS MATERIALIZED (
  SELECT d.* FROM selected s
  CROSS JOIN LATERAL (SELECT * FROM windows ORDER BY ends_at DESC LIMIT 1) w
  CROSS JOIN LATERAL public.ops_downtime(s.run_id, w.starts_at, w.ends_at) d
  WHERE d.status = 'open'
)
SELECT replace(r.display_tag, 'DET-L01-', '') AS "Station",
  CASE WHEN coalesce(r.quality, 'unknown') NOT IN ${routeQuality} THEN 'unknown'
       WHEN d.category IS NOT NULL THEN d.category WHEN seen.at IS NOT NULL THEN 'receipt_seen'
       ELSE 'unknown' END AS "State",
  r.quality AS "Delivery", concat_ws(' · ', r.display_tag, r.name) AS "Equipment",
  round(r.age_s, 1) AS "Age (s)", seen.at AS "Last receipt", r.asset AS "Asset ID"
FROM routes r CROSS JOIN selected s
LEFT JOIN LATERAL (
  SELECT st.category FROM current_stops st
  WHERE st.station = r.asset
  ORDER BY (st.category = 'down_unplanned') DESC, st.started_at DESC LIMIT 1
) d ON true
LEFT JOIN LATERAL (
  SELECT max(p.occurred_at) AS at FROM public.ops_parts p JOIN windows w
    ON p.occurred_at >= w.starts_at AND p.occurred_at < w.ends_at
  WHERE p.run_id = s.run_id AND p.station = r.asset
    AND p.occurred_at >= ${shiftEnd} - interval '2 minutes' AND p.occurred_at < ${shiftEnd}
) seen ON true
WHERE r.position BETWEEN ${first} AND ${last} ORDER BY r.position`);

const processes = ["Rough", "Finish", "Transfer", "Press", "Inspect", "Pack"];
const lamps = [
  ["receipt_seen", "#116052"],
  ["down_planned", "#12517B"],
  ["down_unplanned", "#AB332F"],
  ["blocked", "#915312"],
  ["starved", "#915312"],
  ["idle", "#394452"],
  ["unknown", "#394452"],
] as const;
const stationLabels = Object.fromEntries(
  lamps.map(([key, color], index) => [key, { index, text: states[key][0], color }]),
);

function stage(title: string, start: 0 | 3) {
  const stations = equipment.slice(start, start + 3);
  return panel("stat", {
    id: start === 0 ? 10 : 11,
    width: 12,
    height: 4,
    nullText: "No stations in selection",
    title,
    readout: "station",
    sql: `SELECT "Station", "State" FROM (${stationEvidence(start + 1, start + 3)}) AS line`,
    labels: stationLabels,
    statFields: "/.*/",
    transformations: [
      {
        id: "rowsToFields",
        options: {
          mappings: [
            { fieldName: "Station", handlerKey: "field.name" },
            { fieldName: "State", handlerKey: "field.value" },
          ],
        },
      },
    ],
    description:
      "Process order at the end of the last selected shift slice. Part seen means a receipt within two minutes, not proof of running. Unknown means no recent delivery or no current evidence. Select a station to inspect delivery.",
    fields: stations.map(([asset, tag], index) => {
      const code = tag.slice(-4);
      return field(code, {
        displayName: `${code} · ${processes[start + index]}`,
        links: [viewLink("routes", { asset })],
      });
    }),
    links: ["production", "routes"],
  });
}

const reason = scoped(`${stops}, reasons AS (
  SELECT station, reason, range_agg(tstzrange(span_start, span_end, '[)')) AS ranges
  FROM stops WHERE category = 'down_unplanned' AND span_start < span_end AND station IS NOT NULL
  GROUP BY station, reason
)
SELECT replace(coalesce(reason, 'unclassified'), '_', ' ') AS "Reason",
       sum(extract(epoch FROM upper(span) - lower(span)))::double precision AS "Station time"
FROM reasons CROSS JOIN LATERAL unnest(ranges) AS r(span)
GROUP BY reason ORDER BY "Station time" DESC LIMIT 8`);

export const stationTimeline = (source: string) =>
  scoped(`${source}, recent AS MATERIALIZED (
  SELECT * FROM stops WHERE span_start < span_end AND station IS NOT NULL
  ORDER BY span_start DESC, station, event_id LIMIT 180
), boundaries AS (
  SELECT span_start AS at FROM recent UNION SELECT span_end FROM recent
), slices AS (
  SELECT at, lead(at) OVER (ORDER BY at) AS until FROM boundaries
)
SELECT t.at AS "time", t.until AS "timeEnd", ${stationFields.join(",\n  ")}
FROM slices t LEFT JOIN recent d ON d.span_start <= t.at AND d.span_end > t.at
GROUP BY t.at, t.until ORDER BY t.at`);

const stopLog = scoped(`${stops}
SELECT span_start AS "Window start", span_end AS "Window end", coalesce(tag, station) AS "Station",
       category AS "State", replace(reason, '_', ' ') AS "Reason",
       extract(epoch FROM span_end - span_start)::double precision AS "Duration",
       status AS "At range end", uncertainty AS "Evidence note", station AS "Asset ID"
FROM stops ORDER BY span_start DESC, station, event_id LIMIT 200`);

const activeIncidents = scoped(`${incidentWindow}, open_incidents AS MATERIALIZED (
  SELECT coalesce(replace(i.root_signal, '_', ' '), 'Signal unavailable') AS evidence,
         i.started_at AS first_seen, jsonb_build_object('Source', i.root_asset)::text AS detail
  FROM incidents i CROSS JOIN selected s
  WHERE i.status = 'open' AND EXISTS (SELECT FROM windows WHERE ends_at = s.hi)
  ORDER BY i.started_at DESC LIMIT 30
)
SELECT evidence AS "Evidence", first_seen AS "First seen", detail AS "Incident detail" FROM open_incidents
UNION ALL
SELECT CASE WHEN NOT EXISTS (SELECT FROM selected) THEN 'No run in range'
            WHEN NOT EXISTS (SELECT FROM windows w JOIN selected s ON w.ends_at = s.hi)
              THEN 'No shift slice at range end'
            ELSE 'No open record; check coverage' END, NULL::timestamptz, '{}'::text
WHERE NOT EXISTS (SELECT FROM open_incidents)
ORDER BY "First seen" DESC NULLS LAST`);

const rollingOee = trend({
  view: "kpi_line1_oee",
  cadence: 20,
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
  field("OEE", { color: tone(color.good), "custom.lineWidth": 3 }),
];

const floorCoverage =
  scoped(`SELECT extract(epoch FROM ${shiftEnd} - p.last_seen)::double precision AS "Age (s)", p.oee AS "OEE",
       CASE WHEN s.run_id IS NULL THEN 'No run in range'
            WHEN NOT EXISTS (SELECT 1 FROM windows) THEN 'No matching shift'
            WHEN p.state = 'unknown' AND p.availability IS NULL THEN 'availability_gap'
            WHEN p.state = 'unknown' AND p.performance IS NULL THEN 'performance_gap'
            WHEN p.state = 'unknown' AND p.quality IS NULL THEN 'quality_gap'
            WHEN p.state = 'unknown' THEN 'incomplete' ELSE p.state END AS "Coverage"
FROM input i LEFT JOIN selected s ON true
LEFT JOIN LATERAL public.ops_period(s.run_id, s.lo, s.hi, s.shift) p ON true`);
const time = (name: string) => field(name, { unit: units.instant });
const duration = (name: string) => field(name, { unit: units.seconds });

export const floor = dashboard(
  "floor",
  "Check good output, then separate physical constraints from missing observations.",
  [
    stage("Line 01 / machining → transfer", 0),
    stage("Line 01 / assembly → packing", 3),
    panel("stat", {
      width: 7,
      id: 2,
      title: "Output · selected period",
      sql: period(`p.good AS "Good packs", p.scrap AS "Scrap"`),
      readout: "large",
      description:
        "Line totals for the selected run, range and shift. Good packs include carry-in from earlier orders.",
      fields: [
        field("Good packs", { unit: units.parts, decimals: 0, color: tone(color.good) }),
        field("Scrap", { unit: units.parts, decimals: 0, color: tone(color.plan) }),
      ],
      links: ["quality"],
    }),
    panel("stat", {
      width: 8,
      id: 8,
      title: "Orders · selected period",
      sql: period(`p.target_parts AS "Released", p.started AS "Started"`),
      description:
        "Released counts all parts in orders accepted during the window. Started counts first-station receipts, including earlier orders. Neither is a production target.",
      readout: "large",
      fields: [
        field("Released", { unit: units.parts, decimals: 0, color: tone(color.plan) }),
        field("Started", { unit: units.parts, decimals: 0, color: tone(color.measure) }),
      ],
      links: ["executive"],
    }),
    panel("stat", {
      width: 9,
      id: 3,
      title: "Evidence at range end",
      sql: floorCoverage,
      readout: "compact",
      statFields: "/^(Age \\(s\\)|OEE|Coverage)$/",
      description:
        "Overall equipment effectiveness (OEE) is availability × performance × quality over the selected period. N/A means at least one factor is unavailable. A gap names the first missing factor. Age and coverage at the end of the last selected shift slice. Age is seconds since the newest line observation. One recent observation does not establish coverage for every device. See Edge operations for route-level evidence.",
      fields: [
        field("Age (s)", { decimals: 0 }),
        field("OEE", { unit: units.percent, decimals: 1, noValue: "N/A" }),
        status("Coverage"),
      ],
      links: ["routes"],
    }),
    panel("timeseries", {
      width: 13,
      id: 6,
      title: "Litmus Edge · rolling OEE",
      height: 9,
      unit: units.percent,
      decimals: 1,
      sql: rollingOee,
      fields: oeeFields,
      description:
        "Bucket means of rolling Edge OEE and factors. The window grows to 60 minutes and can restart after a minute of consistent observations following an uncertain stop. A rolling sample can include time before the selected range; gaps show no numeric samples. Not a period total.",
      links: ["production"],
    }),
    panel("timeseries", {
      width: 11,
      id: 9,
      title: "Shop air · compressor AC01",
      height: 9,
      legendStats: ["min", "max"],
      unit: units.bar,
      decimals: 2,
      sql: trend({
        view: "sensor_history",
        cadence: 2,
        where: "h.asset = 'compressor-001' AND h.tag = 'header_pressure'",
        fields: [{ column: "h.value", label: "Header pressure" }],
      }),
      fields: [
        field("Header pressure", {
          color: tone(color.measure),
          "custom.axisSoftMin": 0,
          "custom.fillOpacity": 45,
        }),
      ],
      description:
        "Line-wide context for every station. Mean Modbus header pressure per bucket via Litmus Edge. Min and max refer to those means. Compare pressure loss with station symptoms in Incidents before attributing a cause.",
      links: ["incidents", "energy"],
    }),
    panel("table", {
      width: 15,
      height: 8,
      id: 4,
      title: "Line 01 / station evidence",
      sql: stationEvidence(),
      description:
        "In process order at the end of the last selected shift slice. A current stop category needs an open physical event and recent SQL delivery. A recent receipt means a piece was recorded within the last two selected minutes before that cutoff; it does not certify that the station is still running. Missing delivery leaves state unknown.",
      fields: [
        field("Station", {
          "custom.width": 70,
          links: [viewLink("routes", { asset: assetCell })],
        }),
        status("State", 140),
        status("Delivery", 100),
        field("Age (s)", { decimals: 1, "custom.width": 88 }),
        field("Last receipt", { unit: units.instant, "custom.width": 177 }),
        field("Asset ID", { "custom.hidden": true }),
      ],
      links: ["production", "routes"],
    }),
    panel("table", {
      width: 9,
      height: 8,
      id: 5,
      title: "Open incident evidence",
      sql: activeIncidents,
      description:
        "Open correlations as of the selected end. Select a source to inspect its incident history. No recorded incident does not establish that the line is healthy.",
      transformations: [
        {
          id: "extractFields",
          options: { source: "Incident detail", format: "json", replace: false },
        },
        {
          id: "organize",
          options: {
            indexByName: { Source: 0, Evidence: 1, "First seen": 2, "Incident detail": 3 },
          },
        },
      ],
      fields: [
        field("Source", {
          "custom.width": 128,
          links: [viewLink("incidents", { asset: cellValue })],
        }),
        field("First seen", { unit: units.instant, "custom.width": 165 }),
        field("Incident detail", { "custom.hidden": true }),
      ],
      links: ["incidents"],
    }),
    panel("table", {
      width: 24,
      height: 5,
      id: 7,
      title: "Runs in range",
      sql: runRegister,
      description:
        "Pick a run ID to pin this window to one run. Latest follows the boundary at the selected end; no run is carried forward into an empty window.",
      fields: [
        field("Run started", { unit: units.instant, "custom.width": 165 }),
        field("Run ended", { unit: units.instant, "custom.width": 165 }),
        field("Run ID", { "custom.width": 350, links: [viewLink("floor", { run: cellValue })] }),
      ],
    }),
  ],
);

export const production = dashboard(
  "production",
  "Rank verified stop losses, then read the station timeline before assigning a cause.",
  [
    panel("stat", {
      width: 12,
      height: 6,
      id: 2,
      title: "Period score and time",
      readout: "standard",
      sql: period(
        `p.oee AS "OEE", p.planned_s / 60 AS "Planned", p.downtime_s / 60 AS "Unplanned"`,
      ),
      description:
        "Overall equipment effectiveness (OEE) is the product of availability, performance and quality. Planned minutes exclude physical breaks; overlapping unplanned stops count once. A dash means unknown.",
      fields: [
        field("OEE", { unit: units.percent, decimals: 1, color: tone(color.good) }),
        field("Planned", { unit: "suffix: min", decimals: 1, color: tone(color.plan) }),
        field("Unplanned", { unit: "suffix: min", decimals: 1, color: tone(color.bad) }),
      ],
      links: ["quality", "executive"],
    }),
    panel("gauge", {
      width: 12,
      height: 6,
      id: 3,
      title: "OEE factors",
      unit: units.percent,
      decimals: 1,
      sql: period(
        `p.availability AS "Availability", p.performance AS "Performance", p.quality AS "Quality"`,
      ),
      description:
        "Availability is planned time less unioned line loss divided by planned time. Performance is ideal time for total output divided by run time. Quality is good / total. A dash means unknown.",
      fields: oeeFields.slice(0, 3),
    }),
    panel("state-timeline", {
      width: 16,
      height: 10,
      id: 4,
      title: "Verified station intervals",
      sql: stationTimeline(stops),
      description:
        "Newest 180 confirmed station intervals clipped to run, range and shift. Red is unplanned; amber is blocked or starved; blue is planned. Gaps are unclassified, including outages. Unconfirmed durations are not painted as stops.",
      links: ["routes"],
    }),
    panel("barchart", {
      width: 8,
      height: 10,
      id: 5,
      title: "Unplanned time by reason",
      unit: "suffix: s",
      decimals: 1,
      sql: reason,
      description:
        "Top eight reasons by station-time across clipped and verified intervals. Overlap within each station/reason is unioned. Bars are not additive line loss. Unconfirmed durations are excluded.",
      fields: [field("Station time", { color: tone(color.bad) })],
    }),
    panel("table", {
      width: 24,
      id: 6,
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
      id: 7,
      title: "Recorded material and dispositions",
      readout: "standard",
      unit: units.parts,
      decimals: 0,
      sql: period(`p.started AS "First receipts", p.good AS "Good packs", p.scrap AS "Scrap"`),
      description:
        "Line-wide verified first-station receipts and terminal dispositions in the selected period. They need not balance in this window: work can cross its boundaries.",
      links: ["quality", "executive"],
    }),
    panel("timeseries", {
      width: 14,
      id: 8,
      title: "Edge rolling OEE and factors",
      unit: units.percent,
      decimals: 1,
      sql: rollingOee,
      fields: oeeFields,
      description:
        "Means of Edge samples over rolling windows of up to 60 minutes. Individual points can include production before the selected period. Missing bins remain gaps.",
    }),
  ],
);
