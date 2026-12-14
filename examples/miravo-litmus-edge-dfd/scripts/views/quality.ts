import { assetCell, cellValue, color, units, viewLink } from "./model.ts";
import { dashboard, field, meter, panel, status, tone } from "./panels.ts";
import { runContext, scoped } from "./sql.ts";

const serialOrAsset = (asset: string) =>
  `(s.serial <> '' AND p.serial_id = s.serial OR s.serial = '' AND ${asset})`;

const inspections = `, inspected AS MATERIALIZED (
  SELECT p.*, o.product, o.revision, o.material, o.lot_seq
  FROM selected s JOIN public.ops_parts p ON p.run_id = s.run_id
  JOIN public.ops_orders o ON o.run_id = p.run_id AND o.order_id = p.order_id
  WHERE p.station = 'conveyor-inspect'
    AND ${serialOrAsset("s.asset IN ('*', 'conveyor-inspect', 'cnc-op10')")}
    AND p.occurred_at >= s.lo AND p.occurred_at < s.hi
    AND EXISTS (SELECT FROM windows w WHERE p.occurred_at >= w.starts_at AND p.occurred_at < w.ends_at)
  ORDER BY p.occurred_at DESC, p.serial_id LIMIT 240
), measured AS (
  SELECT p.*, entry.inspection, reading.attempt, reading.measured, reading.decision,
         (entry.inspection->>'lower')::double precision AS lower_mm,
         (entry.inspection->>'upper')::double precision AS upper_mm,
         tool.wear_pct
  FROM inspected p
  CROSS JOIN LATERAL jsonb_to_record(p.history-> -1) AS entry(inspection jsonb)
  CROSS JOIN LATERAL jsonb_to_recordset(entry.inspection->'readings') AS reading(attempt int, measured double precision, decision text)
  LEFT JOIN LATERAL (
    SELECT (step->'machining'->>'wearPct')::double precision AS wear_pct
    FROM jsonb_array_elements(p.history) step WHERE step->>'station' = 'cnc-op10' LIMIT 1
  ) tool ON true
  WHERE entry.inspection->>'unit' = 'mm'
)`;

const dimension = scoped(`${inspections}
SELECT occurred_at AS "time",
       CASE WHEN product = 'DET-A' THEN measured - limits.center END AS "DET-A deviation",
       CASE WHEN product = 'DET-B' THEN measured - limits.center END AS "DET-B deviation",
       lower_mm - limits.center AS "Lower tolerance", upper_mm - limits.center AS "Upper tolerance"
FROM measured CROSS JOIN LATERAL (VALUES ((lower_mm + upper_mm) / 2)) limits(center)
ORDER BY occurred_at, serial_id, attempt`);

const gauge = scoped(`${inspections}
SELECT decision AS "Gauge decision", serial_id AS "Serial", measured AS "Diameter",
       wear_pct AS "OP10 tool wear", attempt AS "Attempt", product AS "Recipe", lot_seq AS "Lot",
       occurred_at AS "Inspection recorded", revision AS "Rev", material AS "Material",
       lower_mm AS "Lower limit", upper_mm AS "Upper limit", order_id AS "Order ID"
FROM measured ORDER BY occurred_at DESC, serial_id, attempt`);

const genealogy =
  scoped(`SELECT p.serial_id AS "Serial", e.tag AS "Station", p.disposition AS "Recorded result",
       p.occurred_at AS "Receipt recorded", o.product AS "Recipe", o.revision AS "Rev",
       o.lot_seq AS "Lot", o.order_id AS "Order ID", p.station AS "Asset ID"
FROM selected s JOIN public.ops_parts p ON p.run_id = s.run_id
JOIN public.ops_orders o ON o.run_id = p.run_id AND o.order_id = p.order_id
JOIN equipment e ON e.asset = p.station
WHERE ${serialOrAsset("s.asset IN ('*', p.station)")}
  AND p.occurred_at >= s.lo AND p.occurred_at < s.hi
  AND EXISTS (SELECT FROM windows w WHERE p.occurred_at >= w.starts_at AND p.occurred_at < w.ends_at)
ORDER BY p.occurred_at DESC, p.serial_id, e.position DESC LIMIT 200`);

const audits = `${runContext}
), audit_windows AS MATERIALIZED (
  SELECT greatest(s.from_at, civil.start_at) AS starts_at, least(s.to_at, civil.end_at) AS ends_at
  FROM selected s CROSS JOIN LATERAL generate_series(
    date_trunc('day', s.from_at AT TIME ZONE 'America/Detroit') - interval '1 day',
    s.to_at AT TIME ZONE 'America/Detroit', interval '1 day') days(day_at)
  CROSS JOIN (VALUES ('Day', 6), ('Afternoon', 14), ('Night', 22)) shifts(name, hour_at)
  CROSS JOIN LATERAL (SELECT (day_at + hour_at * interval '1 hour') AT TIME ZONE 'America/Detroit' AS start_at,
    (day_at + (hour_at + 8) * interval '1 hour') AT TIME ZONE 'America/Detroit' AS end_at) civil
  WHERE s.shift IN ('All', shifts.name) AND civil.start_at < s.to_at AND civil.end_at > s.from_at
), audits AS (
  SELECT a.*, s.serial AS selected_serial, o.lot_seq, o.product, o.revision, (SELECT max(ends_at) FROM audit_windows) AS cutoff
  FROM selected s JOIN public.ops_quality_audits a ON a.run_id = s.run_id
  JOIN public.ops_orders o ON o.run_id = a.run_id AND o.order_id = a.order_id
  WHERE (s.serial <> '' OR s.asset IN ('*', 'conveyor-inspect', 'cnc-op10'))
    AND EXISTS (SELECT 1 FROM audit_windows w WHERE a.recorded_at >= w.starts_at AND a.recorded_at < w.ends_at)
)`;

const findings = `${audits}
SELECT CASE WHEN a.escaped THEN 'Escape' ELSE 'Confirmed' END AS "Audit", a.serial_id AS "Serial",
       a.lot_seq AS "Lot", p.history-> -1->'inspection'->'readings'-> -1->>'decision' AS "Original gauge",
       a.measured_mm AS "Audit mm", a.lower_mm AS "Lower limit", a.upper_mm AS "Upper limit",
       a.recorded_at AS "Recorded", a.inspected_at AS "Inspected",
       a.measured_at AS "Remeasured", a.product AS "Recipe", a.revision AS "Rev", a.order_id AS "Order ID",
       a.audit_id AS "Audit ID"
FROM audits a JOIN public.ops_parts p ON p.run_id = a.run_id AND p.order_id = a.order_id
  AND p.serial_id = a.serial_id AND p.station = 'conveyor-inspect' AND p.occurred_at = a.inspected_at
WHERE a.selected_serial = '' OR a.serial_id = a.selected_serial
ORDER BY a.recorded_at DESC, a.audit_id LIMIT 150`;

const containment = `${audits}, lots AS (
  SELECT DISTINCT a.run_id, a.order_id, a.lot_seq, a.cutoff FROM audits a
  WHERE a.escaped AND (a.selected_serial = '' OR EXISTS (
    SELECT 1 FROM public.ops_parts member
    WHERE member.run_id = a.run_id AND member.order_id = a.order_id
      AND member.serial_id = a.selected_serial AND member.occurred_at < a.cutoff
  ))
)
SELECT CASE WHEN count(b.state) < count(*) OR count(*) FILTER (WHERE b.state = 'unresolved') > 0 THEN 'Unresolved'
            WHEN count(*) FILTER (WHERE b.state = 'scrapped') > 0 THEN 'Scrapped'
            WHEN count(*) FILTER (WHERE b.state = 'shipped') > 0 THEN 'Trace-back'
            ELSE 'Unsent candidate' END AS "Review scope",
       p.serial_id AS "Serial", l.lot_seq AS "Lot", max(p.occurred_at) AS "Last receipt", l.order_id AS "Order ID"
FROM lots l JOIN public.ops_parts p ON p.run_id = l.run_id AND p.order_id = l.order_id AND p.occurred_at < l.cutoff
LEFT JOIN public.ops_business_audit b ON b.run_id = p.run_id AND b.action_id = p.serial_id || ':' || p.station
  AND b.occurred_at = p.occurred_at AND b.cause LIKE 'completion:%'
GROUP BY l.order_id, l.lot_seq, p.serial_id
ORDER BY l.lot_seq DESC, p.serial_id`;

const serialLink = field("Serial", {
  links: [viewLink("quality", { serial: cellValue })],
  mappings: [{ type: "regex", options: { pattern: "^.+:([0-9]+)$", result: { text: "#$1" } } }],
  "custom.width": 98,
});
const recorded = (name: string) =>
  field(name, {
    displayName: "Recorded",
    unit: units.timestamp,
    "custom.width": 175,
  });
const exactMm = (name: string) => field(name, { unit: units.mm, decimals: 4, "custom.width": 115 });
const detail = (...names: string[]) => names.map((name) => field(name, { "custom.hidden": true }));
const lot = field("Lot", { "custom.width": 65 });

export const quality = dashboard(
  "quality",
  "Compare the original gauge with later audits. Follow an escaped serial to review its lot.",
  [
    panel("timeseries", {
      width: 24,
      height: 10,
      id: 4,
      title: "Diameter drift against recipe tolerance",
      sql: dimension,
      unit: units.mm,
      decimals: 4,
      points: true,
      description:
        "Measured diameter minus the midpoint of its recorded recipe limits, in mm. Original attempts, including rechecks, are plotted at receipt time for the latest 240 inspections. Tolerances are engineering limits, not statistical control limits.",
      fields: [
        field("DET-A deviation", {
          displayName: "DET-A",
          color: tone(color.measure),
          "custom.pointSize": 7,
        }),
        field("DET-B deviation", {
          displayName: "DET-B",
          color: tone(color.good),
          "custom.pointSize": 7,
        }),
        ...["Lower tolerance", "Upper tolerance"].map((name) =>
          field(name, { color: tone(color.warn), "custom.pointSize": 4 }),
        ),
      ],
    }),
    panel("table", {
      width: 24,
      height: 8,
      id: 5,
      title: "Inspection attempts and tool wear",
      sql: gauge,
      description:
        "Each attempt in the latest 240 inspections. Select a serial number to trace the full serial within this run. Wear is the OP10 reading. Inspect data for limits, material, revision and order ID.",
      fields: [
        recorded("Inspection recorded"),
        serialLink,
        lot,
        exactMm("Diameter"),
        status("Gauge decision", 145),
        field("Attempt", { "custom.width": 90 }),
        field("OP10 tool wear", {
          displayName: "OP10 wear",
          unit: "percent",
          decimals: 1,
          ...meter(color.measure, 170),
          max: 100,
        }),
        ...detail("Rev", "Material", "Lower limit", "Upper limit", "Order ID"),
      ],
      links: ["maintenance"],
    }),
    panel("table", {
      width: 24,
      height: 6,
      id: 2,
      title: "Later audits / original gauge",
      sql: findings,
      description:
        "Latest 150 audits recorded in the selected shifts. Select the original run even after production ends. An escape is a later measurement outside recipe limits. Select its serial to review the lot. Inspect data for inspection and remeasurement times, recipe and IDs.",
      fields: [
        field("Audit", {
          "custom.cellOptions": { type: "color-text" },
          mappings: [{ type: "value", options: { Escape: { text: "Escape", color: color.bad } } }],
        }),
        serialLink,
        lot,
        recorded("Recorded"),
        exactMm("Audit mm"),
        status("Original gauge", 140),
        exactMm("Lower limit"),
        exactMm("Upper limit"),
        ...detail("Inspected", "Remeasured", "Recipe", "Rev", "Order ID", "Audit ID"),
      ],
    }),
    panel("table", {
      width: 24,
      height: 6,
      id: 3,
      title: "Proposed containment / lot review",
      sql: containment,
      description:
        "Escaped serials and siblings with receipts before the last selected shift slice ends. Selecting a sibling keeps its lot in view. Trace-back means shipped. Verify unsent stock physically. Gaps remain unresolved. No hold is implied.",
      fields: [
        field("Review scope", { "custom.width": 165 }),
        serialLink,
        lot,
        field("Last receipt", { unit: units.timestamp, "custom.width": 175 }),
        field("Order ID", { "custom.wrapText": true }),
      ],
    }),
    panel("table", {
      width: 24,
      height: 8,
      id: 6,
      title: "Serial route and disposition history",
      sql: genealogy,
      description:
        "Newest 200 station receipts in the window. An exact serial shows all its in-range station records even when equipment is selected. Later station results are separate observations. A good station result alone does not prove a shipment.",
      fields: [
        recorded("Receipt recorded"),
        serialLink,
        lot,
        status("Recorded result", 150),
        field("Rev", { "custom.width": 70 }),
        field("Station", {
          links: [viewLink("routes", { asset: assetCell })],
        }),
        ...detail("Order ID", "Asset ID"),
      ],
      links: ["production", "executive"],
    }),
  ],
);
