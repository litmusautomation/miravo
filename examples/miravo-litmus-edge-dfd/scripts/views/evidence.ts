import { assetCell, cellValue, color, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { stationTimeline } from "./production.ts";
import { incidentWindow, routes, scoped, sensors, symptoms, trend } from "./sql.ts";

const incidentSummary = scoped(`${incidentWindow}
SELECT count(*) AS "Recorded", count(*) FILTER (WHERE status = 'open') AS "Confirmed open",
       count(*) FILTER (WHERE status IS NULL OR status NOT IN ('open', 'closed')) AS "Unknown status",
       (SELECT count(*) FROM equipment a WHERE EXISTS (
          SELECT FROM incidents i WHERE a.asset = ANY(i.affected_ids)
       )) AS "Affected assets"
FROM incidents HAVING EXISTS (SELECT FROM windows)`);

const incidentEvidence = scoped(`${incidentWindow}
SELECT i.status AS "At range end", coalesce(e.tag, i.root_asset) AS "Candidate source",
       i.summary AS "Edge report", i.started_at AS "First observation", string_agg(a.tag, ', ' ORDER BY a.position) AS "Affected equipment",
       i.ended_at AS "Closure observed", i.root_signal AS "Observed signal",
       CASE WHEN i.root_signal = 'header_pressure' THEN i.root_value END AS "Header pressure",
       i.uncertainty AS "Evidence limit", i.event_id AS "Incident ID", i.root_asset AS "Asset ID"
FROM incidents i
LEFT JOIN equipment e ON e.asset = i.root_asset
LEFT JOIN equipment a ON a.asset = ANY(i.affected_ids)
GROUP BY i.started_at, i.ended_at, e.tag, i.status, i.root_signal, i.root_value, i.summary, i.uncertainty, i.event_id, i.root_asset
ORDER BY i.started_at DESC, i.event_id LIMIT 180`);

const symptomLog = scoped(`${symptoms}
SELECT coalesce(tag, station) AS "Station", category AS "State", span_start AS "First in range",
       replace(reason, '_', ' ') AS "Observed reason",
       extract(epoch FROM span_end - span_start)::double precision AS "Verified duration",
       status AS "At range end", station AS "Asset ID"
FROM stops ORDER BY span_start DESC, station, event_id LIMIT 160`);

const delivery = scoped(`${routes}
SELECT display_tag AS "Equipment", quality AS "SQL delivery", round(age_s, 1) AS "Age (s)",
       driver_status AS "Source health", protocol AS "Driver", name AS "Name", asset AS "Asset ID",
       observed_at AS "Observed", expected_s AS "Expected cadence", route AS "SQL origin",
       'acme_detroit_' || replace(asset, '-', '_') AS "Twin / DeviceHub alias"
FROM routes ORDER BY CASE quality WHEN 'bad' THEN 1 WHEN 'stale' THEN 2
  WHEN 'recent' THEN 4 WHEN 'fresh' THEN 4 ELSE 3 END, position`);

const routeSummary = scoped(`${routes}
SELECT count(*) FILTER (WHERE quality IN ('fresh','recent')) AS "Recent",
       count(*) FILTER (WHERE quality = 'stale') AS "Stale",
       count(*) FILTER (WHERE quality = 'bad') AS "Bad",
       count(*) FILTER (WHERE quality IS NULL OR quality NOT IN ('fresh','recent','stale','bad')) AS "Missing or unknown"
FROM routes HAVING count(*) > 0`);

const mqttEvidence = trend({
  view: "kpi_asset_health",
  cadence: 10,
  fields: [
    {
      column: "CASE WHEN h.health_conveyor_inspect IS NOT NULL THEN 1.0 ELSE 0.0 END",
      label: "CV01 health proxy present",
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

const instant = (name: string) => field(name, { unit: units.instant, "custom.width": 176 });
const elapsed = (name: string) => field(name, { unit: units.seconds, "custom.width": 160 });
const rootLink = field("Asset ID", {
  "custom.width": 165,
  links: [viewLink("routes", { asset: cellValue })],
});

export const incidents = dashboard(
  "incidents",
  "Read the pressure change and station symptoms in time order. A correlation is evidence for an investigation, not a confirmed cause.",
  [
    panel("stat", {
      width: 24,
      height: 4,
      id: 5,
      title: "Edge reports · check gaps",
      readout: "standard",
      decimals: 0,
      sql: incidentSummary,
      fields: [
        field("Confirmed open", {
          thresholds: {
            mode: "absolute",
            steps: [
              { color: color.plan, value: null },
              { color: color.warn, value: 1 },
            ],
          },
        }),
        field("Unknown status", { color: tone(color.unknown) }),
        field("Affected assets", { color: tone(color.plan) }),
      ],
      description:
        "Reports overlapping the selection and distinct equipment named as affected. At range end, unknown status means neither open nor closed is confirmed. Check SQL delivery before interpreting an empty log.",
      links: ["routes"],
    }),
    panel("timeseries", {
      width: 24,
      height: 7,
      id: 3,
      title: "AC01 pressure evidence",
      unit: units.bar,
      decimals: 2,
      sql: sensors(
        "compressor-001",
        [{ tag: "header_pressure", label: "Header pressure · gaps mean no samples" }],
        ["cnc-op10", "cnc-op20", "robot-transfer", "press-op40", "conveyor-inspect", "robot-pack"],
      ),
      fields: [
        field("Header pressure · gaps mean no samples", {
          links: [viewLink("energy", { asset: "compressor-001" })],
          "custom.axisSoftMin": 0,
          "custom.fillOpacity": 45,
          "custom.axisWidth": 122,
        }),
      ],
      description:
        "Mean Modbus TCP header pressure per time bucket. Look for a decline before station symptoms and recovery before output. Unobserved samples are gaps.",
      links: ["energy"],
    }),
    panel("state-timeline", {
      width: 24,
      height: 8,
      id: 6,
      title: "Verified station symptoms",
      sql: stationTimeline(symptoms),
      description:
        "Latest 180 verified station intervals in the selected shifts. A selected source also shows overlapping stops at its reported affected stations. Red indicates unplanned stops, amber blocked or starved and blue planned. Gaps are unclassified. Compare timestamps with pressure above, not just the shape of the trace.",
      links: ["production"],
    }),
    panel("table", {
      width: 24,
      height: 6,
      id: 2,
      title: "Correlated incidents",
      sql: incidentEvidence,
      description:
        "Newest 180 Edge reports in the selected shifts. A late open cannot override a closure. Select a candidate to check delivery. No report does not rule out a fault.",
      fields: [
        status("At range end", 125),
        field("Candidate source", {
          "custom.width": 155,
          links: [viewLink("routes", { asset: assetCell })],
        }),
        instant("First observation"),
        field("Affected equipment", { "custom.width": 170, "custom.wrapText": true }),
        instant("Closure observed"),
        field("Observed signal", { "custom.width": 170 }),
        field("Header pressure", { unit: units.bar, decimals: 2, "custom.width": 150 }),
        field("Edge report", { "custom.width": 365, "custom.wrapText": true }),
        ...["Evidence limit", "Incident ID"].map((name) =>
          field(name, { "custom.width": 320, "custom.wrapText": true }),
        ),
        rootLink,
      ],
      links: ["maintenance", "routes"],
    }),
    panel("table", {
      width: 24,
      height: 7,
      id: 4,
      title: "Independent station symptoms",
      sql: symptomLog,
      description:
        "Newest 160 station transitions clipped to each selected Detroit shift. A source selection includes overlapping stops at its reported affected stations. Compare their UTC timestamps with pressure and incident closure; this register contains no inferred stop for a communication outage.",
      fields: [
        field("Station", {
          "custom.width": 140,
          links: [viewLink("routes", { asset: assetCell })],
        }),
        status("State", 145),
        instant("First in range"),
        field("Observed reason", { "custom.width": 180, "custom.wrapText": true }),
        status("At range end", 125),
        elapsed("Verified duration"),
        rootLink,
      ],
      links: ["production"],
    }),
  ],
);

function coverage(code: string, shade: string) {
  return field(`${code} health proxy present`, {
    min: 0,
    max: 1,
    color: tone(shade),
    "custom.drawStyle": "bars",
    "custom.barAlignment": 1,
    "custom.fillOpacity": 75,
    "custom.lineWidth": 0,
    "custom.showPoints": "always",
    "custom.pointSize": 3,
  });
}

export const edge = dashboard(
  "routes",
  "Check when each path last delivered to SQL. A recent Analytics row cannot prove that a driver or its source is healthy.",
  [
    panel("stat", {
      width: 24,
      height: 4,
      id: 2,
      title: "Device delivery · shift end",
      readout: "standard",
      decimals: 0,
      nullText: "No matching run or shift",
      sql: routeSummary,
      description:
        "Device counts as of the last selected shift slice. Stale means at least three missed expected reporting intervals. Counts describe observations, not physical line state or driver connection.",
      fields: [
        field("Recent", { color: tone(color.good) }),
        field("Stale", {
          thresholds: {
            mode: "absolute",
            steps: [
              { color: color.plan, value: null },
              { color: color.warn, value: 1 },
            ],
          },
        }),
        field("Bad", {
          thresholds: {
            mode: "absolute",
            steps: [
              { color: color.plan, value: null },
              { color: color.bad, value: 1 },
            ],
          },
        }),
        field("Missing or unknown", { color: tone(color.unknown) }),
      ],
    }),
    panel("table", {
      width: 24,
      height: 12,
      id: 3,
      title: "DeviceHub and twin delivery paths",
      sql: delivery,
      description:
        "One row per device from the selected run and final shift slice. Observed and Expected cadence describe the SQL route, not a direct DeviceHub heartbeat. Source health is separate and remains unknown unless measured. Use the Twin / DeviceHub alias in Edge; use Asset ID to keep context in Grafana.",
      fields: [
        field("Equipment", {
          "custom.width": 140,
          links: [viewLink("routes", { asset: assetCell })],
        }),
        status("SQL delivery", 116),
        field("Age (s)", { decimals: 1, "custom.width": 72 }),
        status("Source health", 135),
        field("Driver", { "custom.width": 110 }),
        field("Name", { "custom.width": 220 }),
        field("SQL origin", { "custom.width": 360 }),
        field("Twin / DeviceHub alias", { "custom.width": 290 }),
        instant("Observed"),
        elapsed("Expected cadence"),
        field("Asset ID", {
          "custom.width": 165,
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
      height: 7,
      id: 4,
      title: "MQTT / CV01 delivery coverage",
      fields: [coverage("CV01", color.measure)],
      unit: units.percent,
      decimals: 0,
      sql: mqttEvidence,
      description:
        "Share of retained Edge asset-health frames carrying the conveyor health proxy within each bucket. No SQL frames give a gap. Missing proxy values may indicate a route problem; this does not count device heartbeats or physical stops.",
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      id: 5,
      title: "MQTT / P01 delivery coverage",
      fields: [coverage("P01", color.good)],
      unit: units.percent,
      decimals: 0,
      sql: coolantEvidence,
      description:
        "Share of retained Edge asset-health frames carrying the coolant pump proxy within each bucket. No SQL frames give a gap. Compare with CV01 before attributing a shared MQTT problem.",
    }),
  ],
);
