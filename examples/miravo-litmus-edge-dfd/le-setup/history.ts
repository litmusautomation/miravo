import { createHash } from "node:crypto";
import { assetMarker, type DetroitExport, type ExportedConnector } from "./identity.js";

const base = {
  hostname: "postgresql",
  port: 5432,
  username: "acme",
  password: "***",
  database: "acme",
  createTable: false,
  commitTimeout: 1000,
  maxTransactionSize: 100,
  bulkSize: 0,
  workersCount: 1,
  throttlingLimit: 0,
  persistentStorage: true,
  queueMode: "lifo",
  plSizeLimitGB: 1,
};

const events = [
  {
    name: "downtime",
    id: "033a364a-6f3e-4ea3-ac2d-6bdefbfdfeab",
    topicId: "dd45101c-caea-41fc-82c2-7f3c2a50f372",
    fields: ["area", "line", "station", "category", "reason"],
  },
  {
    name: "correlation",
    id: "827efc49-6c0e-4acd-b0de-3697d933559c",
    topicId: "1ba25aba-a6d4-415b-be7b-05036d42f705",
    fields: ["root_asset", "root_signal", "root_value", "affected_assets", "summary", "lost_parts"],
  },
];

function mapping(fields: string[]) {
  return Object.fromEntries(fields.map((key) => [key, `{{.${key}}}`]));
}

function checkEvents(connectors: PublisherExport["cc"]["instances"]) {
  const invalid = new Error(
    "Unsupported or unsanitized Detroit identity/template. Restore the two enabled Detroit PostgreSQL routes in le-setup/le-template.json.",
  );
  if (connectors.length !== events.length) throw invalid;
  for (const [index, { name, id, topicId, fields }] of events.entries()) {
    const connector = connectors[index];
    if (!connector) throw invalid;
    let config = connector.config;
    try {
      if (typeof config === "string") config = JSON.parse(config);
    } catch {
      throw invalid;
    }
    const table = `${name}_events`;
    const expected = {
      id,
      enabled: true,
      isSystem: false,
      errorLogging: name === "downtime",
      providerId: "postgresql",
      config: {
        ...base,
        name: `plant-events-${name}`,
        table,
        mapping: mapping([
          "event_id",
          "status",
          "site",
          "started_ms",
          "ended_ms",
          "duration_s",
          ...fields,
        ]),
      },
      topics: [
        {
          id: topicId,
          enabled: true,
          isLocalToRemote: true,
          localName: `acme.detroit.events.${name}`,
          remoteName: table,
        },
      ],
    };
    if (!Bun.deepEquals({ ...connector, config }, expected, true)) throw invalid;
  }
}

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

export interface PublisherExport {
  analytics2: DetroitExport["analytics2"];
  devicehub: {
    Devs: {
      Dev: { id: string; name: string; meta_tags: string | Record<string, unknown> };
      Registers: { deviceId: string; tag_name: string }[];
    }[];
  };
  cc: {
    instances: (Omit<ExportedConnector, "config"> & { config: string | Record<string, unknown> })[];
  };
}

const groups = new Map([
  ["events.downtime", "downtime-events"],
  ["events.correlation", "air-cascade"],
  ["kpi.line1.oee", "line1-oee"],
  ["kpi.energy", "energy"],
  ["kpi.predictive", "predictive"],
  ["kpi.health", "condition-health"],
  ["kpi.anomaly", "condition-health"],
]);

export function historyConnectors(
  { devicehub, analytics2, cc }: PublisherExport,
  owner: string,
  namespace = owner,
) {
  checkEvents(cc.instances);
  const published = new Set<string>();
  function publish(topic: string) {
    if (published.has(topic))
      throw new Error(
        `Duplicate Detroit publisher for ${topic}. Restore le-setup/le-template.json.`,
      );
    published.add(topic);
  }
  for (const { Dev, Registers } of devicehub.Devs) {
    const tags = typeof Dev.meta_tags === "string" ? JSON.parse(Dev.meta_tags) : Dev.meta_tags;
    if (tags.miravo !== assetMarker(owner, Dev.name))
      throw new Error("Detroit publisher ownership mismatch. Restore the matching plant export.");
    for (const register of Registers) {
      if (register.deviceId !== Dev.id)
        throw new Error("Detroit register ownership mismatch. Restore le-setup/le-template.json.");
      publish(`devicehub.alias.${Dev.name}.${register.tag_name}`);
    }
  }
  const { Processors, Positions, Workspaces } = analytics2;
  for (const processor of Processors) {
    if (processor.IsActive !== true || processor.FunctionName !== "DataHub Publish") continue;
    const topic = processor.Config.settings.topic;
    const group =
      topic?.startsWith("acme.detroit.") && groups.get(topic.slice("acme.detroit.".length));
    if (!topic || !group)
      throw new Error(
        "Missing Detroit publisher or unexpected topic. Restore le-setup/le-template.json.",
      );
    const positions = Positions.filter((p) => p.ID === processor.ID);
    const workspace = Workspaces.filter((w) => w.Name === group);
    if (
      positions.length !== 1 ||
      positions[0]?.GroupName !== group ||
      workspace.length !== 1 ||
      !workspace[0]?.ID ||
      positions[0].WorkspaceID !== workspace[0].ID
    )
      throw new Error(
        "Detroit Analytics publisher ownership mismatch. Restore le-setup/le-template.json.",
      );
    publish(topic);
  }
  for (const topic of [
    ...events.map((e) => `acme.detroit.events.${e.name}`),
    ...streams.map((s) => s.topic),
  ]) {
    if (!published.has(topic))
      throw new Error(`Missing Detroit publisher for ${topic}. Restore le-setup/le-template.json.`);
  }
  return streams.map(({ topic, table, fields }) => ({
    config: JSON.stringify({
      ...base,
      name: table.replaceAll("_", "-"),
      table,
      mapping: { ...mapping(fields), observed_ms: "{{.timestamp}}" },
    }),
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
  }));
}
