import { color, equipment, sqlString, units, viewLink } from "./model.ts";
import { dashboard, field, meter, panel, status, tone } from "./panels.ts";
import { period, scoped, sensors, trend } from "./sql.ts";

const loads = equipment
  .filter(([asset]) => asset !== "pump-coolant" && asset !== "genset-001")
  .map(([asset, tag, name]) => ({
    column: `kw_${asset.replaceAll("-", "_")}`,
    label: tag.slice(tag.lastIndexOf("-") + 1),
    tag,
    asset,
    name,
  }));

const peakPower = scoped(`, distinct_frames AS (
  SELECT DISTINCT h.time, h.kw_plant, h.kwh_plant, ${loads.map(({ column }) => `h.${column}`).join(", ")}
  FROM windows w JOIN public.kpi_energy h ON h.time >= w.starts_at AND h.time < w.ends_at
), frames AS (
  SELECT *, count(*) OVER (PARTITION BY time) AS versions FROM distinct_frames
), peak AS (
  SELECT * FROM frames h
  WHERE h.versions = 1 AND h.kw_plant >= 0 AND h.kwh_plant >= 0
    ${loads.map(({ column, asset }) => (asset === "vfd-001" ? `AND (h.${column} IS NULL OR h.${column} >= 0)` : `AND h.${column} >= 0`)).join("\n    ")}
  ORDER BY kw_plant DESC, time LIMIT 1
)
SELECT k.tag AS "Equipment", k.kw AS "Demand", k.name AS "Load", p.time AS "Observed",
       CASE WHEN k.kw IS NULL THEN 'missing' WHEN k.derived THEN 'estimated_power' ELSE 'Reported power' END AS "Basis"
FROM peak p CROSS JOIN selected s CROSS JOIN LATERAL (VALUES
  ${loads
    .map(
      ({ asset, column, tag, name }) =>
        `(${[tag, name, asset].map(sqlString).join(", ")}, p.${column}, ${asset === "compressor-001" || asset === "conveyor-inspect"})`,
    )
    .join(",\n  ")}
) k(tag, name, asset, kw, derived)
WHERE s.asset IN ('*', k.asset)
ORDER BY k.kw DESC NULLS LAST, k.tag`);

const demand = trend({
  view: "kpi_energy",
  cadence: 15,
  fields: loads.map((load) => ({ ...load, column: `h.${load.column}` })),
});
const loadTones = [
  color.measure,
  color.compare,
  color.good,
  color.accent,
  "#b7c688",
  "#d6a587",
  color.warn,
  "#6caec3",
  "#d5d9df",
];

const energySummary = period(`p.kwh AS "Measured energy", p.peak_kw AS "Peak",
       CASE WHEN p.energy_coverage = 'complete' AND p.usd_per_good IS NOT NULL THEN p.kwh / nullif(p.good, 0) END AS "Usage",
       p.usd_per_good AS "Est. cost", p.energy_coverage AS "Coverage"`);

export const energy = dashboard(
  "energy",
  "Find the loads behind the measured peak. Cost uses an assumed 0.12 USD/kWh; the site subtotal can be partial.",
  [
    panel("stat", {
      width: 13,
      height: 4,
      readout: "standard",
      title: "Meter totals · selected period",
      statFields: "/^(Measured energy|Energy|Peak|Coverage)$/",
      nullText: "N/A",
      sql: energySummary,
      description:
        "Totals ignore the equipment filter. Partial coverage can exclude the drive or missing intervals. Peak is the highest reported subtotal. Meter changes exclude resets and gaps.",
      fields: [
        field("Measured energy", {
          displayName: "Energy",
          unit: units.kwh,
          decimals: 2,
          color: tone(color.good),
        }),
        field("Peak", { unit: units.kw, decimals: 1 }),
        status("Coverage"),
      ],
      links: ["routes"],
    }),
    panel("stat", {
      width: 11,
      height: 4,
      readout: "standard",
      title: "Per good pack",
      statFields: "/^(Usage|Est\\. cost)$/",
      nullText: "N/A",
      sql: energySummary,
      description:
        "Line energy and estimated cost divided by good packs. Both require complete coverage and eligible output. Assumed tariff: USD 0.12/kWh.",
      fields: [
        field("Usage", { unit: units.energyPerGood, decimals: 3 }),
        field("Est. cost", { unit: units.usdPerGood, decimals: 3 }),
      ],
      links: ["executive"],
    }),
    panel("timeseries", {
      width: 24,
      height: 10,
      title: "Reported demand by load",
      sql: demand,
      unit: units.kw,
      decimals: 1,
      description:
        "Mean of reported kW per bucket; gaps are not zero demand. Compressor and conveyor kW are estimated from current (400 V, power factor 0.86, three phase). A missing drive is not counted as measured. Series are not stacked.",
      fields: loads.map(({ asset, label }, index) =>
        field(label, {
          color: tone(loadTones[index] ?? color.measure),
          "custom.fillOpacity": 0,
          ...(asset === "robot-transfer"
            ? { "custom.lineStyle": { fill: "dash", dash: [6, 4] } }
            : {}),
          links: [viewLink("routes", { asset })],
        }),
      ),
      links: ["routes"],
    }),
    panel("table", {
      width: 24,
      height: 12,
      title: "Loads at the reported peak",
      sql: peakPower,
      description:
        "Loads ranked at the line peak, before the equipment filter. A missing drive makes the subtotal partial. Compressor and conveyor estimates use current, not direct power readings.",
      fields: [
        field("Equipment", { "custom.width": 145 }),
        field("Demand", { ...meter(color.measure, 260), unit: units.kw, decimals: 2 }),
        field("Observed", { unit: units.timestamp, "custom.width": 175 }),
        status("Basis", 200),
      ],
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      title: "AC01 shop-air header",
      legendStats: ["min", "max"],
      sql: sensors("compressor-001", [{ tag: "header_pressure", label: "Header pressure" }]),
      unit: units.bar,
      decimals: 2,
      description:
        "Bucket mean of pressure delivered through Modbus TCP → DeviceHub → SQL history. Check the incident evidence for station symptoms; pressure alone does not locate a leak.",
      links: ["incidents"],
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      title: "CH01 cooling supply",
      sql: sensors("chiller-001", [
        { tag: "supply_temp", label: "Supply" },
        { tag: "supply_target", label: "Target" },
      ]),
      unit: units.temp,
      decimals: 1,
      fields: [
        field("Target", {
          color: tone(color.plan),
          "custom.lineStyle": { fill: "dash", dash: [5, 5] },
        }),
      ],
      description:
        "Mean S7 temperature and target within each time bucket; an unreported target is blank, not zero. Compare with asset heat and load to investigate cooling loss.",
      links: ["maintenance"],
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      title: "AC01 discharge flow",
      fields: [field("Discharge flow", { color: tone(color.good) })],
      sql: sensors("compressor-001", [{ tag: "discharge_flow", label: "Discharge flow" }]),
      unit: units.flow,
      decimals: 1,
      description:
        "Mean observed compressor discharge flow in cubic feet per minute. Compare pressure and current before attributing elevated demand to an air leak.",
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      title: "AC01 motor current",
      fields: [field("Motor current", { color: tone(color.compare) })],
      sql: sensors("compressor-001", [{ tag: "motor_current", label: "Motor current" }]),
      unit: units.amps,
      decimals: 1,
      description:
        "Mean Modbus TCP motor-current reading. Current is an input to Edge's compressor demand estimate and is not a direct power measurement.",
    }),
  ],
);
