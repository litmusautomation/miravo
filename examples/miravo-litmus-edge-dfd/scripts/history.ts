import { createHash } from "node:crypto";

interface Stream {
  topic: string;
  table: string;
  fields: string[];
}

const stations = [
  "cnc_op10",
  "cnc_op20",
  "robot_transfer",
  "press_op40",
  "conveyor_inspect",
  "robot_pack",
];
const streams: Stream[] = [
  {
    topic: "acme.detroit.kpi.line1.oee",
    table: "history_line1_oee",
    fields: [
      "line_oee",
      "line_availability",
      "line_performance",
      "line_quality",
      "good_parts",
      "scrap_parts",
      "parts_per_hour",
      ...stations.map((s) => `${s}_availability`),
    ],
  },
  {
    topic: "acme.detroit.kpi.energy",
    table: "history_energy",
    fields: [
      "kw_plant",
      "kw_production",
      "kw_utilities",
      "kwh_plant",
      "kwh_production",
      "kwh_utilities",
      "kwh_per_good_part",
      ...[...stations, "compressor_001", "chiller_001", "vfd_001"].map((s) => `kw_${s}`),
    ],
  },
  {
    topic: "acme.detroit.kpi.health",
    table: "history_asset_health",
    fields: [
      "worst_asset",
      "health_min",
      "health_cnc_op10",
      "health_cnc_op20",
      "health_press_op40",
      "health_conveyor_inspect",
      "health_compressor_001",
      "health_pump_coolant",
      "health_chiller_001",
    ],
  },
  {
    topic: "acme.detroit.kpi.predictive",
    table: "history_predictive",
    fields: ["cnc_op10", "cnc_op20"].flatMap((s) =>
      [
        "vibration_rms",
        "tool_wear_pct",
        "vibration_trend_per_h",
        "bearing_hours_to_limit",
        "tool_hours_to_change",
      ].map((field) => `${s}_${field}`),
    ),
  },
  {
    topic: "acme.detroit.kpi.anomaly",
    table: "history_anomaly",
    fields: ["source", "value", "moving_average", "upper_limit", "lower_limit", "anomaly"],
  },
];

// The exported connector maps payload fields, not the subscription name. Keep
// each alias separate so two vibration axes cannot be merged into one series.
for (const [device, tags] of Object.entries({
  cnc_op10: ["bearing_temp", "vibration_x", "vibration_y", "vibration_z"],
  compressor_001: ["header_pressure", "discharge_flow", "motor_current"],
  chiller_001: ["supply_temp", "supply_target"],
})) {
  for (const tag of tags) {
    streams.push({
      topic: `devicehub.alias.acme_detroit_${device}.${tag}`,
      table: `history_${tag}`,
      fields: ["value"],
    });
  }
}

function historyId(namespace: string, name: string) {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name)
    .digest();
  bytes[6] = ((bytes[6] ?? 0) & 15) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function historyConnectors(
  base: Record<string, unknown>,
  namespace: string,
  published: Set<string>,
) {
  return streams.map(({ topic, table, fields }) => {
    if (!published.has(topic))
      throw new Error(`Missing Detroit publisher for ${topic}. Restore le-setup/le-template.json.`);
    const mapping = Object.fromEntries(fields.map((key) => [key, `{{.${key}}}`]));
    mapping["observed_ms"] = "{{.timestamp}}";
    return {
      config: JSON.stringify({ ...base, name: table.replaceAll("_", "-"), table, mapping }),
      enabled: true,
      errorLogging: true,
      id: historyId(namespace, table),
      isSystem: false,
      providerId: "postgresql",
      topics: [
        {
          enabled: true,
          id: historyId(namespace, topic),
          isLocalToRemote: true,
          localName: topic,
          remoteName: table,
        },
      ],
    };
  });
}
