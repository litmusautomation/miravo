import { cellValue, color, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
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
SELECT decision AS "Gauge decision", measured AS "Diameter", serial_id AS "Serial",
       occurred_at AS "Inspection recorded", attempt AS "Attempt", product AS "Recipe", revision AS "Rev",
       lot_seq AS "Lot", material AS "Material", lower_mm AS "Lower limit", upper_mm AS "Upper limit",
       wear_pct AS "OP10 tool wear", order_id AS "Order ID"
FROM measured ORDER BY occurred_at DESC, serial_id, attempt`);

const genealogy = scoped(`SELECT p.occurred_at AS "Receipt recorded", p.serial_id AS "Serial",
       e.tag AS "Station", p.disposition AS "Recorded result", o.product AS "Recipe", o.revision AS "Rev",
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
       a.lot_seq AS "Lot", a.recorded_at AS "Recorded", a.measured_mm AS "Audit mm",
       p.history-> -1->'inspection'->'readings'-> -1->>'decision' AS "Original gauge",
       a.lower_mm AS "Lower limit", a.upper_mm AS "Upper limit", a.inspected_at AS "Inspected",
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

const serialLink = field("Serial", { links: [viewLink("quality", { serial: cellValue })] });
const exactMm = (name: string) => field(name, { unit: units.mm, decimals: 4 });

export const quality = dashboard(
  "quality",
  "Compare the original gauge with later audits. Follow an escaped serial to review its lot.",
  [
    panel("table", {
      width: 14,
      height: 8,
      title: "Later audits / original gauge",
      sql: findings,
      description:
        "Latest 150 audits recorded in the selected shifts, even after production ends. Select the original run to see later audits. An escape is a later measurement outside the recipe limits. The original final gauge decision stays unchanged. Select an escaped serial to review its lot.",
      fields: [
        serialLink,
        exactMm("Audit mm"),
        exactMm("Lower limit"),
        exactMm("Upper limit"),
        ...["Recorded", "Inspected", "Remeasured"].map((name) =>
          field(name, { unit: units.instant }),
        ),
      ],
    }),
    panel("table", {
      width: 10,
      height: 8,
      title: "Proposed containment / lot review",
      sql: containment,
      description:
        "Escaped serials and siblings with receipts before the last selected shift slice ends, including earlier receipts. Selecting a sibling keeps its affected lot in view. Trace-back means already shipped. Unsent candidates need physical verification. Gaps are unresolved. This proposal does not prove stock on hand or a hold.",
      fields: [
        field("Review scope", { "custom.width": 155 }),
        serialLink,
        field("Last receipt", { unit: units.instant }),
      ],
    }),
    panel("timeseries", {
      width: 24,
      height: 10,
      title: "Diameter drift against recipe tolerance",
      sql: dimension,
      unit: units.mm,
      decimals: 4,
      points: true,
      description:
        "Measured diameter minus the midpoint of its recorded recipe limits, in mm. Original attempts, including rechecks, are plotted at receipt time for the latest 240 inspections. Tolerances are engineering limits, not statistical control limits.",
      fields: [
        field("DET-A deviation", { color: tone(color.measure) }),
        field("DET-B deviation", { color: tone(color.compare) }),
        ...["Lower tolerance", "Upper tolerance"].map((name) =>
          field(name, { color: tone(color.warn), "custom.pointSize": 2 }),
        ),
      ],
    }),
    panel("table", {
      width: 24,
      title: "Inspection attempts and tool wear",
      sql: gauge,
      description:
        "One row per measured attempt in the latest 240 in-range inspection receipts. Click the serial to filter the whole route; the lot and recipe identify its production cohort. Wear is the recorded OP10 value, not a tool serial or a service forecast.",
      fields: [
        field("Inspection recorded", { unit: units.instant }),
        serialLink,
        exactMm("Diameter"),
        exactMm("Lower limit"),
        exactMm("Upper limit"),
        status("Gauge decision"),
        field("OP10 tool wear", { unit: "percent", decimals: 1 }),
      ],
      links: ["maintenance"],
    }),
    panel("table", {
      width: 24,
      title: "Serial route and disposition history",
      sql: genealogy,
      description:
        "Newest 200 station receipts in the window. An exact serial shows all its in-range station records even when equipment is selected. Later station results are separate observations. A good station result alone does not prove a shipment.",
      fields: [
        field("Receipt recorded", { unit: units.instant }),
        serialLink,
        status("Recorded result"),
        field("Asset ID", { links: [viewLink("routes", { asset: cellValue })] }),
      ],
      links: ["production", "executive"],
    }),
  ],
);
