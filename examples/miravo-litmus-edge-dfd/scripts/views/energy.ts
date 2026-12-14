import { color, equipment, sqlString, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { period, scoped, sensors, trend } from "./sql.ts";

const loads = equipment
  .filter(([asset]) => asset !== "pump-coolant" && asset !== "genset-001")
  .map(([asset, tag, name]) => ({
    column: `kw_${asset.replaceAll("-", "_")}`,
    label: tag,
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
SELECT k.tag AS "Equipment", k.name AS "Load", k.kw AS "Demand", p.time AS "Observed",
       CASE WHEN k.kw IS NULL THEN 'missing' WHEN k.derived THEN 'estimated_power' ELSE 'Reported power' END AS "Basis"
FROM peak p CROSS JOIN selected s CROSS JOIN LATERAL (VALUES
  ${loads
    .map(
      ({ asset, column, label, name }) =>
        `(${[label, name, asset].map(sqlString).join(", ")}, p.${column}, ${asset === "compressor-001" || asset === "conveyor-inspect"})`,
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
  "#7c9eff",
  color.accent,
  "#b7c688",
  "#d6a587",
  color.warn,
  "#6caec3",
  "#d5d9df",
];

export const energy = dashboard(
  "energy",
  "Find the loads behind the measured peak. Cost uses an assumed 0.12 USD/kWh; the site subtotal can be partial.",
  [
    panel("stat", {
      width: 24,
      height: 5,
      title: "Period energy and cost",
      statFields: "/.*/",
      nullText: "Unknown",
      sql: period(`p.kwh AS "Measured energy", p.peak_kw AS "Observed peak",
       CASE WHEN p.energy_coverage = 'complete' AND p.usd_per_good IS NOT NULL THEN p.kwh / nullif(p.good, 0) END AS "Energy / good pack",
       p.usd_per_good AS "Estimated cost / good pack", p.energy_coverage AS "Coverage"`),
      description:
        "Line-wide energy from signed, valid same-run meter increments; resets and missing intervals are not bridged. Peak is the largest reported subtotal. Coverage reflects the SQL read model, not a whole-site utility bill. Intensity and cost are withheld if their denominator or coverage is unsupported.",
      fields: [
        field("Measured energy", { unit: units.kwh, decimals: 2 }),
        field("Observed peak", { unit: units.kw, decimals: 1 }),
        field("Energy / good pack", { unit: units.energyPerGood, decimals: 3 }),
        field("Estimated cost / good pack", { unit: units.usdPerGood, decimals: 3 }),
        status("Coverage"),
      ],
      links: ["executive", "routes"],
    }),
    panel("timeseries", {
      width: 15,
      height: 11,
      title: "Reported demand by load",
      sql: demand,
      unit: units.kw,
      decimals: 1,
      description:
        "Mean of reported kW per bucket; gaps are not zero demand. Compressor and conveyor kW are estimated from current (400 V, power factor 0.86, three phase). A missing drive is not counted as measured. Series are not stacked.",
      fields: loads.map(({ asset, label }, index) =>
        field(label, {
          color: tone(loadTones[index] ?? color.measure),
          links: [viewLink("routes", { asset })],
        }),
      ),
      links: ["routes"],
    }),
    panel("table", {
      width: 9,
      height: 11,
      title: "Loads at the reported peak",
      sql: peakPower,
      description:
        "One simultaneous Edge frame at the highest valid reported subtotal, before any equipment filter. Only reported loads are listed. Missing load values and coverage below complete prevent whole-site attribution.",
      fields: [
        field("Demand", { unit: units.kw, decimals: 2 }),
        field("Observed", { unit: units.instant }),
        status("Basis"),
      ],
    }),
    panel("timeseries", {
      width: 12,
      title: "AC01 shop-air header",
      sql: sensors("compressor-001", [{ tag: "header_pressure", label: "Header pressure" }]),
      unit: units.bar,
      decimals: 2,
      description:
        "Bucket mean of pressure delivered through Modbus TCP → DeviceHub → SQL history. Check the incident evidence for station symptoms; pressure alone does not locate a leak.",
      links: ["incidents"],
    }),
    panel("timeseries", {
      width: 12,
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
      title: "AC01 discharge flow",
      sql: sensors("compressor-001", [{ tag: "discharge_flow", label: "Discharge flow" }]),
      unit: units.flow,
      decimals: 1,
      description:
        "Mean observed compressor discharge flow in cubic feet per minute. Compare pressure and current before attributing elevated demand to an air leak.",
    }),
    panel("timeseries", {
      width: 12,
      title: "AC01 motor current",
      sql: sensors("compressor-001", [{ tag: "motor_current", label: "Motor current" }]),
      unit: units.amps,
      decimals: 1,
      description:
        "Mean Modbus TCP motor-current reading. Current is an input to Edge's compressor demand estimate and is not a direct power measurement.",
    }),
  ],
);
