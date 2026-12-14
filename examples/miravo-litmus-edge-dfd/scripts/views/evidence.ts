import { cellValue, color, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { routes, scoped, sensors, stops, trend } from "./sql.ts";

const incidentEvidence =
  scoped(`SELECT i.started_at AS "First observation", i.status AS "At range end",
       e.tag AS "Candidate source", i.ended_at AS "Closure observed", i.root_signal AS "Observed signal",
       CASE WHEN i.root_signal = 'header_pressure' THEN i.root_value END AS "Header pressure",
       string_agg(a.tag, ', ' ORDER BY a.position) AS "Affected equipment",
       i.summary AS "Edge report", i.uncertainty AS "Evidence limit", i.event_id AS "Incident ID", i.root_asset AS "Asset ID"
FROM selected s CROSS JOIN LATERAL public.ops_incidents(s.run_id, s.lo, s.hi) i
LEFT JOIN equipment e ON e.asset = i.root_asset
LEFT JOIN equipment a ON a.asset = ANY(regexp_split_to_array(i.affected_assets, '\\s*,\\s*'))
WHERE (s.asset IN ('*', i.root_asset) OR s.asset = ANY(regexp_split_to_array(i.affected_assets, '\\s*,\\s*')))
  AND EXISTS (SELECT FROM windows w WHERE i.started_at < w.ends_at
              AND (i.started_at >= w.starts_at OR coalesce(i.ended_at, s.hi) > w.starts_at))
GROUP BY i.started_at, i.ended_at, e.tag, i.status, i.root_signal, i.root_value, i.summary, i.uncertainty, i.event_id, i.root_asset
ORDER BY i.started_at DESC, i.event_id LIMIT 180`);

const symptomLog = scoped(`${stops}
SELECT span_start AS "First in range", coalesce(tag, station) AS "Station", category AS "State",
       replace(reason, '_', ' ') AS "Observed reason", status AS "At range end",
       extract(epoch FROM span_end - span_start)::double precision AS "Verified duration", station AS "Asset ID"
FROM stops ORDER BY span_start DESC, station, event_id LIMIT 160`);

const delivery = scoped(`${routes}
SELECT display_tag AS "Equipment", quality AS "SQL delivery", age_s AS "Age",
       driver_status AS "Source health", name AS "Name", protocol AS "Driver", observed_at AS "Observed",
       expected_s AS "Expected cadence", route AS "SQL origin",
       'acme_detroit_' || replace(asset, '-', '_') AS "Twin / DeviceHub alias", asset AS "Asset ID"
FROM routes ORDER BY position`);

const routeSummary = scoped(`${routes}
SELECT count(*) FILTER (WHERE quality IN ('fresh','recent')) AS "Recent",
       count(*) FILTER (WHERE quality = 'stale') AS "Stale",
       count(*) FILTER (WHERE quality = 'bad') AS "Bad",
       count(*) FILTER (WHERE quality IS NULL OR quality NOT IN ('fresh','recent','stale','bad')) AS "Missing or unknown"
FROM routes HAVING count(*) > 0`);

const mqttEvidence = trend({
  view: "kpi_energy",
  cadence: 15,
  fields: [
    {
      column: "CASE WHEN h.kw_conveyor_inspect IS NOT NULL THEN 1.0 ELSE 0.0 END",
      label: "CV01 power proxy present",
      asset: "conveyor-inspect",
    },
  ],
});

const coolantEvidence = trend({
  view: "kpi_asset_health",
  cadence: 10,
  fields: [
    {
      column: "CASE WHEN h.health_pump_coolant IS NOT NULL THEN 1.0 ELSE 0.0 END",
      label: "P01 health proxy present",
      asset: "pump-coolant",
    },
  ],
});

const instant = (name: string) => field(name, { unit: units.instant });
const elapsed = (name: string) => field(name, { unit: units.seconds });
const rootLink = field("Asset ID", { links: [viewLink("routes", { asset: cellValue })] });

export const incidents = dashboard(
  "incidents",
  "Read the pressure change and station symptoms in time order. A correlation is evidence for an investigation, not a confirmed cause.",
  [
    panel("table", {
      width: 24,
      height: 9,
      title: "Correlated incidents",
      sql: incidentEvidence,
      description:
        "Newest 180 recorded occurrences intersecting the selected shifts. A late open does not override a confirmed closure. Affected equipment comes from Edge reports; unsupported lost-piece estimates are omitted.",
      fields: [
        instant("First observation"),
        instant("Closure observed"),
        status("At range end"),
        field("Header pressure", { unit: units.bar, decimals: 2 }),
        rootLink,
      ],
      links: ["maintenance", "routes"],
    }),
    panel("timeseries", {
      width: 11,
      height: 10,
      title: "AC01 pressure evidence",
      unit: units.bar,
      decimals: 2,
      sql: sensors(
        "compressor-001",
        [{ tag: "header_pressure", label: "Observed header pressure" }],
        ["cnc-op10", "cnc-op20", "robot-transfer", "press-op40", "conveyor-inspect", "robot-pack"],
      ),
      fields: [
        field("Observed header pressure", {
          links: [viewLink("energy", { asset: "compressor-001" })],
        }),
      ],
      description:
        "Mean Modbus TCP header pressure per time bucket. Look for a decline before station symptoms and recovery before output. Unobserved samples are gaps.",
      links: ["energy"],
    }),
    panel("table", {
      width: 13,
      height: 10,
      title: "Independent station symptoms",
      sql: symptomLog,
      description:
        "Newest 160 station transitions clipped to each selected Detroit shift. Compare their UTC timestamps with pressure and incident closure; this register contains no inferred stop for a communication outage.",
      fields: [
        instant("First in range"),
        status("State"),
        status("At range end"),
        elapsed("Verified duration"),
        rootLink,
      ],
      links: ["production"],
    }),
  ],
);

export const edge = dashboard(
  "routes",
  "Check when each path last delivered to SQL. A recent Analytics row cannot prove that a driver or its source is healthy.",
  [
    panel("stat", {
      width: 24,
      height: 4,
      title: "Delivery at the last matching shift slice",
      sql: routeSummary,
      description:
        "Device counts as of the last selected shift slice. Stale means at least three missed expected reporting intervals. Counts describe observations, not physical line state or driver connection.",
      fields: [
        field("Recent", { color: tone(color.good) }),
        field("Stale", { color: tone(color.warn) }),
        field("Bad", { color: tone(color.bad) }),
        field("Missing or unknown", { color: tone(color.unknown) }),
      ],
    }),
    panel("table", {
      width: 24,
      height: 12,
      title: "DeviceHub and twin delivery paths",
      sql: delivery,
      description:
        "One row per device from the selected run and final shift slice. Observed and Expected cadence describe the SQL route, not a direct DeviceHub heartbeat. Source health is separate and remains unknown unless measured. Use the Twin / DeviceHub alias in Edge; use Asset ID to keep context in Grafana.",
      fields: [
        status("SQL delivery"),
        status("Source health"),
        elapsed("Age"),
        instant("Observed"),
        elapsed("Expected cadence"),
        field("Asset ID", {
          links: [
            viewLink("routes", { asset: cellValue }),
            viewLink("energy", { asset: cellValue }),
            viewLink("maintenance", { asset: cellValue }),
          ],
        }),
      ],
      links: ["floor", "incidents"],
    }),
    panel("timeseries", {
      width: 12,
      title: "MQTT / CV01 delivery coverage",
      unit: units.percent,
      decimals: 0,
      sql: mqttEvidence,
      description:
        "Share of retained Edge energy frames carrying the conveyor power proxy within each bucket. No SQL frames give a gap. Missing proxy values may indicate a route problem; this does not count device heartbeats or physical stops.",
    }),
    panel("timeseries", {
      width: 12,
      title: "MQTT / P01 delivery coverage",
      unit: units.percent,
      decimals: 0,
      sql: coolantEvidence,
      description:
        "Share of retained Edge asset-health frames carrying the coolant pump proxy within each bucket. No SQL frames give a gap. Compare with CV01 before attributing a shared MQTT problem.",
    }),
  ],
);
