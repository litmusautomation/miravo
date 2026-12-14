import { color, units } from "./model.ts";
import { dashboard, field, meter, panel, status, tone } from "./panels.ts";
import { period, scoped } from "./sql.ts";

const compare = scoped(`, focus AS (
  SELECT s.run_id, w.*,
         (date_trunc('day', (w.starts_at AT TIME ZONE 'America/Detroit') - clock.shift_offset)
           + clock.shift_offset) AS local_start
  FROM selected s CROSS JOIN windows w
  CROSS JOIN LATERAL (VALUES (CASE w.shift_name WHEN 'Day' THEN interval '6 hours'
       WHEN 'Afternoon' THEN interval '14 hours' ELSE interval '22 hours' END)) clock(shift_offset)
  ORDER BY w.ends_at DESC LIMIT 1
), offset_clock AS (
  SELECT f.*, starts_at - (local_start AT TIME ZONE 'America/Detroit') AS elapsed_before,
         ends_at - starts_at AS elapsed_span
  FROM focus f
), candidates AS (
  SELECT f.*, ((local_start - interval '1 day') AT TIME ZONE 'America/Detroit') + elapsed_before AS prior_start
  FROM offset_clock f
), equal_span AS (
  SELECT f.*, q.starts_at AS matched_start, q.ends_at AS matched_end
  FROM candidates f LEFT JOIN LATERAL public.ops_shifts(f.run_id, f.prior_start, f.prior_start + f.elapsed_span, f.shift_name) q
    ON q.starts_at = f.prior_start AND q.ends_at = f.prior_start + f.elapsed_span AND q.planned_s = f.planned_s
), periods AS (
  SELECT e.run_id, e.shift_name, e.planned_s, w.* FROM equal_span e
  CROSS JOIN LATERAL (VALUES (1, 'Selected', e.starts_at, e.ends_at),
                             (2, 'Prior day', e.matched_start, e.matched_end)) w(position, label, lo, hi)
)
SELECT t.label AS "Window", p.good AS "Good", p.scrap AS "Scrap", p.oee AS "OEE",
       p.downtime_s AS "Line loss", CASE WHEN t.lo IS NULL THEN 'No match' ELSE p.state END AS "Evidence",
       p.usd_per_good AS "Est. cost / good", p.energy_coverage AS "Energy", p.energy_cost_usd AS "Est. cost",
       t.shift_name AS "Shift", t.lo AS "From", t.hi AS "To",
       CASE WHEN t.lo IS NOT NULL THEN extract(epoch FROM t.hi - t.lo) END AS "Elapsed",
       CASE WHEN t.lo IS NOT NULL THEN t.planned_s END AS "Planned"
FROM periods t LEFT JOIN LATERAL public.ops_period(t.run_id, t.lo, t.hi, t.shift_name) p ON true
ORDER BY t.position`);

const mix = scoped(`SELECT o.product AS "Recipe", o.revision AS "Rev", o.material AS "Material",
       count(*) AS "Accepted orders", sum(o.quantity) AS "Released quantity"
FROM selected s JOIN public.ops_orders o ON o.run_id = s.run_id
WHERE o.accepted_at >= s.lo AND o.accepted_at < s.hi
  AND EXISTS (SELECT FROM windows w WHERE o.accepted_at >= w.starts_at AND o.accepted_at < w.ends_at)
GROUP BY o.product, o.revision, o.material ORDER BY "Released quantity" DESC, o.product, o.revision, o.material LIMIT 40`);

const orders = scoped(`SELECT r.planned_at AS "Requested",
       CASE WHEN o.accepted_at < (SELECT max(ends_at) FROM windows) THEN o.accepted_at END AS "Accepted",
       o.lot_seq AS "Lot", r.product AS "Recipe", o.revision AS "Rev", o.material AS "Material",
       r.quantity AS "Requested quantity", r.order_id AS "Order ID"
FROM selected s JOIN public.ops_requests r ON r.run_id = s.run_id
LEFT JOIN public.ops_orders o ON o.run_id = r.run_id AND o.order_id = r.order_id
WHERE (o.accepted_at >= s.lo AND o.accepted_at < s.hi OR r.planned_at >= s.lo AND r.planned_at < s.hi)
  AND EXISTS (SELECT FROM windows w WHERE r.planned_at >= w.starts_at AND r.planned_at < w.ends_at
                 OR o.accepted_at >= w.starts_at AND o.accepted_at < w.ends_at)
ORDER BY r.planned_at DESC, r.order_id LIMIT 150`);

export const executive = dashboard(
  "executive",
  "Compare equal elapsed slices of the same Detroit shift. Check recipe mix and evidence coverage before attributing a change.",
  [
    panel("stat", {
      width: 13,
      id: 4,
      title: "Selected shifts · production",
      readout: "standard",
      decimals: 0,
      nullText: "N/A",
      sql: period(`p.good AS "Good packs", p.scrap AS "Scrap", p.target_parts AS "Released"`),
      description:
        "Line totals across selected shifts. Released counts whole orders accepted in range. Good packs can include earlier orders, so the difference is not lost output.",
      fields: [
        field("Good packs", { unit: units.parts, color: tone(color.good) }),
        field("Scrap", { unit: units.parts }),
        field("Released", { unit: units.parts, color: tone(color.plan) }),
      ],
      links: ["production"],
    }),
    panel("stat", {
      width: 11,
      id: 7,
      title: "Selected shifts · effectiveness",
      readout: "standard",
      nullText: "N/A",
      statFields: "/.*/",
      sql: period(`p.oee AS "OEE", p.state AS "Evidence"`),
      description:
        "OEE = availability × performance × quality. Check Production for missing factors.",
      fields: [field("OEE", { unit: units.percent, decimals: 1 }), status("Evidence")],
      links: ["production", "routes"],
    }),
    panel("table", {
      width: 24,
      height: 5,
      id: 2,
      title: "Same shift / previous day",
      sql: compare,
      description:
        "Last selected Detroit shift slice vs. the prior day in this run. No match means the same elapsed offsets and planned time were unavailable. Compare mix before attributing changes. Line loss counts overlapping unplanned stops once. Energy shows meter coverage. Estimated costs assume $0.12/kWh.",
      fields: [
        field("Window", { "custom.width": 100 }),
        field("Good", {
          "custom.width": 80,
          color: tone(color.good),
          "custom.cellOptions": { type: "color-text" },
        }),
        field("Scrap", { "custom.width": 75 }),
        field("OEE", { "custom.width": 90, unit: units.percent, decimals: 1 }),
        status("Evidence", 145),
        field("Est. cost", { unit: units.usd, decimals: 2, "custom.width": 100 }),
        field("Est. cost / good", { unit: units.usdPerGood, decimals: 3, "custom.width": 145 }),
        status("Energy", 100),
        ...["From", "To"].map((name) => field(name, { unit: units.instant, "custom.width": 215 })),
        ...["Elapsed", "Planned", "Line loss"].map((name) =>
          field(name, { unit: units.seconds, "custom.width": 110 }),
        ),
      ],
      links: ["production", "energy"],
    }),
    panel("table", {
      width: 13,
      height: 5,
      id: 3,
      title: "Last shift slice / estimated lost opportunity",
      sql: scoped(`SELECT m.low AS "Low", m.estimate AS "Estimate", m.high AS "High",
       m.matched_windows AS "Matches", m.basis AS "Baseline and coverage"
FROM selected s CROSS JOIN LATERAL public.ops_loss_estimate(s.run_id, s.lo, s.hi, s.shift) m`),
      description:
        "Line-wide unplanned seconds counted once × mean good parts per planned second. Low and high use observed rates from healthy slices at the same Detroit hours with the same recipe in the prior seven days. Incomplete evidence or fewer than two matches leaves the estimate unknown. This is potential output, not a count of missed orders.",
      fields: [
        ...["Low", "Estimate", "High"].map((name) =>
          field(name, { unit: units.parts, decimals: 1, "custom.width": 95 }),
        ),
        field("Matches", { "custom.width": 100 }),
        field("Baseline and coverage", { "custom.wrapText": true }),
      ],
      links: ["production"],
    }),
    panel("table", {
      width: 11,
      height: 5,
      id: 5,
      title: "Accepted mix / full selection",
      sql: mix,
      fields: [
        field("Rev", { "custom.width": 60 }),
        field("Accepted orders", { displayName: "Orders" }),
        field("Released quantity", { ...meter(color.measure, 180), displayName: "Released" }),
      ],
      description:
        "Order releases accepted within the selected run and Detroit shift windows, grouped by recipe and revision. Released quantity is not the number completed.",
      links: ["quality"],
    }),
    panel("table", {
      width: 24,
      id: 6,
      title: "Order release register",
      sql: orders,
      description:
        "Newest 150 orders requested or accepted in the selected shift windows. Requests can await stock before reservation. Acceptance is an observed handoff, not completion. Later acknowledgments are not shown in historical views.",
      fields: [
        ...["Requested", "Accepted"].map((name) =>
          field(name, { unit: units.instant, "custom.width": 215 }),
        ),
        field("Lot", { "custom.width": 70 }),
        field("Rev", { "custom.width": 65 }),
        field("Requested quantity", { unit: units.parts, displayName: "Quantity" }),
        field("Order ID", { "custom.width": 385 }),
      ],
      links: ["quality", "production"],
    }),
  ],
);
