import { assetCell, color, units, viewLink } from "./model.ts";
import { dashboard, field, panel, status, tone } from "./panels.ts";
import { scoped, sensors, trend } from "./sql.ts";

const service =
  scoped(`SELECT e.tag AS "Equipment", r.status AS "Request status", r.reason AS "Measured trigger",
       r.occurred_at AS "Recorded", r.request_id AS "Request ID", r.asset AS "Asset ID"
FROM selected s JOIN public.ops_service r ON r.run_id = s.run_id
LEFT JOIN equipment e ON e.asset = r.asset
WHERE (s.asset = '*' OR r.asset = s.asset)
  AND r.occurred_at >= s.lo AND r.occurred_at < s.hi
  AND EXISTS (SELECT FROM windows w WHERE r.occurred_at >= w.starts_at AND r.occurred_at < w.ends_at)
ORDER BY r.occurred_at DESC, r.request_id LIMIT 150`);

function machiningTrend(suffix: string) {
  return trend({
    view: "kpi_predictive",
    cadence: 30,
    fields: [
      { column: `h.cnc_op10_${suffix}`, label: "DET-L01-OP10", asset: "cnc-op10" },
      { column: `h.cnc_op20_${suffix}`, label: "DET-L01-OP20", asset: "cnc-op20" },
    ],
  });
}

const vibrationBands = trend({
  view: "kpi_anomaly",
  cadence: 10,
  where: "h.source = 'cnc-op10/vibration_rms'",
  fields: [
    { column: "h.value", label: "Vibration RMS", asset: "cnc-op10" },
    { column: "h.moving_average", label: "Moving baseline", asset: "cnc-op10" },
    { column: "h.upper_limit", label: "Upper band", asset: "cnc-op10" },
    { column: "h.lower_limit", label: "Lower band", asset: "cnc-op10" },
    {
      column: "CASE WHEN h.anomaly = 1 THEN h.value END",
      label: "Highest flagged sample",
      asset: "cnc-op10",
      method: "max",
    },
  ],
});

const stations = [
  field("DET-L01-OP10", { displayName: "OP10", color: tone(color.measure) }),
  field("DET-L01-OP20", { displayName: "OP20", color: tone(color.compare) }),
];

export const maintenance = dashboard(
  "maintenance",
  "Check wear against load and review service requests. Remaining life is withheld until a forecast passes held-out tests.",
  [
    panel("timeseries", {
      width: 15,
      height: 9,
      id: 2,
      title: "Spindle vibration trend",
      legendStats: ["max"],
      sql: machiningTrend("vibration_rms"),
      unit: units.vibration,
      decimals: 2,
      fields: [
        ...stations,
        field("DET-L01-OP20", {
          "custom.thresholdsStyle": { mode: "dashed" },
          thresholds: {
            mode: "absolute",
            steps: [
              { color: "transparent", value: null },
              { color: color.warn, value: 2.8 },
            ],
          },
        }),
      ],
      description:
        "Mean Edge RMS vibration per bucket. The dashed line is an illustrative OP20 watch threshold (2.8 mm/s), not a safety limit. Compare similar loads. Offline qualification f9be052: before scheduled service, zero positive trends qualified on three simulated wear histories; the threshold alerted on all three. Neither method alerted on the three paired healthy controls. No lifetime prediction or live performance guarantee.",
      links: ["energy", "routes"],
    }),
    panel("timeseries", {
      width: 9,
      height: 9,
      id: 3,
      title: "Tool wear trend",
      sql: machiningTrend("tool_wear_pct"),
      unit: "percent",
      decimals: 1,
      fields: stations,
      description:
        "Bucket mean of observed wear percentage. A reset is a change in the signal, not proof of approved service. Compare with measured dimensions for that lot.",
      links: ["quality"],
    }),
    panel("timeseries", {
      width: 9,
      height: 8,
      id: 7,
      title: "Machining load",
      unit: units.kw,
      decimals: 1,
      fields: stations,
      sql: trend({
        view: "kpi_energy",
        cadence: 15,
        fields: [
          { column: "h.kw_cnc_op10", label: "DET-L01-OP10", asset: "cnc-op10" },
          { column: "h.kw_cnc_op20", label: "DET-L01-OP20", asset: "cnc-op20" },
        ],
      }),
      description:
        "Mean reported demand. Compare vibration and wear at similar loads, recipes and operating states. Load alone cannot identify a comparable cut.",
    }),
    panel("timeseries", {
      width: 15,
      height: 8,
      id: 5,
      title: "OP10 vibration bands",
      sql: vibrationBands,
      unit: units.vibration,
      decimals: 2,
      description:
        "Bucket means for the measured signal and rolling statistical bands, plus the highest flagged point per bucket. The bands mark deviations; they are not engineering limits or a life forecast.",
      fields: [
        field("Vibration RMS", { displayName: "RMS" }),
        field("Moving baseline", {
          displayName: "Baseline",
          color: tone(color.plan),
          "custom.fillOpacity": 0,
        }),
        ...["Upper", "Lower"].map((displayName) =>
          field(`${displayName} band`, {
            displayName,
            color: tone(color.warn),
            "custom.fillOpacity": 0,
            "custom.lineStyle": { fill: "dash", dash: [5, 5] },
          }),
        ),
        field("Highest flagged sample", {
          displayName: "Flagged max",
          color: tone(color.bad),
          "custom.lineWidth": 0,
          "custom.fillOpacity": 0,
          "custom.showPoints": "always",
          "custom.pointSize": 6,
        }),
      ],
      links: ["routes"],
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      id: 6,
      title: "OP10 bearing temperature",
      fields: [field("Bearing temperature", { color: tone(color.accent) })],
      unit: units.temp,
      decimals: 1,
      sql: sensors("cnc-op10", [{ tag: "bearing_temp", label: "Bearing temperature" }]),
      description:
        "Means of DeviceHub bearing temperature observations. Check whether heat follows vibration and compare at similar load. A lack of readings does not imply cooling.",
    }),
    panel("timeseries", {
      width: 12,
      height: 7,
      id: 8,
      title: "OP10 vibration axes",
      unit: units.vibration,
      decimals: 2,
      sql: sensors("cnc-op10", [
        { tag: "vibration_x", label: "X" },
        { tag: "vibration_y", label: "Y" },
        { tag: "vibration_z", label: "Z" },
      ]),
      fields: [
        field("Y", { color: tone(color.compare) }),
        field("Z", { color: tone(color.accent) }),
      ],
      description:
        "Separate means of DeviceHub observations per axis, in mm/s. They are independent of the Edge rolling bands; missing axes are not reconstructed.",
    }),
    panel("table", {
      width: 24,
      height: 6,
      id: 4,
      title: "Service request register",
      sql: service,
      description:
        "Latest 150 requests from Edge observations. A proposal does not confirm service. Select equipment for incident evidence. Inspect data for request IDs.",
      fields: [
        field("Recorded", { unit: units.timestamp, "custom.width": 175 }),
        status("Request status", 145),
        field("Equipment", {
          "custom.width": 145,
          links: [viewLink("incidents", { asset: assetCell })],
        }),
        field("Measured trigger", { "custom.wrapText": true }),
        field("Asset ID", { "custom.hidden": true }),
        field("Request ID", { "custom.hidden": true }),
      ],
      links: ["incidents"],
    }),
  ],
);
