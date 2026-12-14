import { cellValue, color, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { scoped } from "./sql.ts";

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

const serialLink = field("Serial", { links: [viewLink("quality", { serial: cellValue })] });
const exactMm = (name: string) => field(name, { unit: units.mm, decimals: 4 });

export const quality = dashboard(
  "quality",
  "Review the original gauge attempts, then follow that serial through the stations. Independent audit findings are not in this feed.",
  [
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
