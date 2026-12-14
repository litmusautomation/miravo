import { join } from "node:path";

const grafana = join(import.meta.dir, "../grafana");
const input = join(grafana, "dashboards");
const output = join(grafana, "appliance/dashboards");
const datasource = { type: "grafana-postgresql-datasource", uid: "plant-events" };

// The translator only accepts these reviewed dashboards, independent of JSON whitespace.
const sources = new Map([
  ["01-plant-overview.json", "c89a6652c5d67755988938bea0c1d7ceb4ab6141e4a56e5c51fed56409467782"],
  ["02-line-oee.json", "ccd57ea9fe1691a24d9c1c51d3de2ce99724e51277b4e1a5c8f2c466978c4c27"],
  [
    "03-condition-predictive.json",
    "70468de7a2e5684ff81a05bb671590a37772df2d5db98afcfd6966dd8318bad9",
  ],
  ["04-energy-utilities.json", "1d537e0b820649e086daa2b11d9ac9b075441cae3cda4563b95b3c9181264e65"],
]);

interface SqlTarget {
  refId: string;
  datasource: typeof datasource;
  format: string;
  rawQuery: boolean;
  editorMode: string;
  rawSql: string;
}

interface InfluxTarget {
  refId: string;
  resultFormat: string;
  query: string;
  alias?: string;
}

interface Dashboard {
  panels: { id: number; datasource: typeof datasource; targets: (InfluxTarget | SqlTarget)[] }[];
  templating: { list: { name: string; current: { value: string } }[] };
}

const sensors = new Map<number, [string, string[]]>([
  [23, ["cnc-op10", ["vibration_x", "vibration_y", "vibration_z"]]],
  [24, ["cnc-op10", ["bearing_temp"]]],
  [38, ["compressor-001", ["header_pressure"]]],
  [39, ["chiller-001", ["supply_temp", "supply_target"]]],
  [40, ["compressor-001", ["discharge_flow", "motor_current"]]],
]);

const bucket = "$__timeGroupAlias(time,'$__interval',NULL)";
const filter = "$__timeFilter(time)";
const group = "GROUP BY 1 ORDER BY 1";
const signalVariable = `\${signal:sqlstring}`;

function sql(id: number, { alias, query }: InfluxTarget): string {
  const sensor = sensors.get(id);
  if (sensor && alias) {
    const [asset, tags] = sensor;
    const fields = tags.map((tag) => {
      const label = alias === "$tag_tag" ? tag : alias;
      return `avg(value) FILTER (WHERE tag = '${tag}') AS "${label}"`;
    });
    return `SELECT ${bucket}, ${fields.join(", ")} FROM public.sensor_history WHERE ${filter} AND asset = '${asset}' AND tag IN ('${tags.join("', '")}') ${group}`;
  }

  const match = /^SELECT (.+) FROM "(kpi_\w+)" WHERE /.exec(query);
  if (!match?.[1] || !match[2]) throw new Error(`Review the unsupported query in panel ${id}.`);
  const [, fields, view] = match;
  const from = `FROM public.${view} WHERE ${filter}`;
  const signal = view === "kpi_anomaly" ? ` AND source = ${signalVariable}` : "";
  if (fields.startsWith("mean(")) {
    return `SELECT ${bucket}, ${fields.replaceAll("mean(", "avg(")} ${from}${signal} ${group}`;
  }
  if (fields.startsWith("last(")) {
    const columns = fields.split(", ").map((selector) => {
      const match = /^last\(("\w+")\)(?: AS ("[^"]+"))?$/.exec(selector);
      if (!match?.[1]) throw new Error(`Review the last selector in panel ${id}.`);
      return { field: match[1], label: match[2] ?? match[1] };
    });
    const first = columns[0];
    if (columns.length === 1 && first) {
      return `SELECT time, ${first.field} AS ${first.label} ${from} AND ${first.field} IS NOT NULL ORDER BY time DESC LIMIT 1`;
    }
    const latest = columns.map(
      ({ field, label }) =>
        `(SELECT ${field} FROM samples WHERE ${field} IS NOT NULL ORDER BY time DESC LIMIT 1) AS ${label}`,
    );
    const present = columns.map(({ field }) => `${field} IS NOT NULL`);
    return `WITH samples AS (SELECT time, ${columns.map((c) => c.field).join(", ")} ${from})
SELECT max(time) AS time, ${latest.join(", ")}
FROM samples WHERE ${present.join(" OR ")} HAVING count(*) > 0`;
  }
  const spread = /^spread\("(\w+)"\)$/.exec(fields);
  if (spread?.[1]) {
    const field = spread[1];
    return `SELECT max(time) AS time, max(reading) - min(reading) AS ${field}
FROM (
  SELECT time, ${field} AS reading, max(${field}) OVER (ORDER BY time) AS peak
  ${from} AND ${field} IS NOT NULL
) samples
HAVING count(*) > 0 AND count(*) FILTER (WHERE reading < peak) = 0`;
  }
  if (id === 6) return `SELECT ${fields} ${from} ORDER BY time DESC LIMIT 1`;
  if (id === 22) return `SELECT time, ${fields} ${from}${signal} AND anomaly = 1 ORDER BY time`;
  throw new Error(`Review the unsupported aggregation in panel ${id}.`);
}

function convert(dashboard: Dashboard) {
  for (const panel of dashboard.panels) {
    if (panel.datasource.uid !== "le-tsdb") continue;
    panel.datasource = datasource;
    panel.targets = panel.targets.map((target) => {
      if (!("query" in target)) throw new Error(`Review mixed targets in panel ${panel.id}.`);
      return {
        refId: target.refId,
        datasource,
        format: target.resultFormat,
        rawQuery: true,
        editorMode: "code",
        rawSql: sql(panel.id, target),
      };
    });
  }
}

async function generate() {
  const names = Array.from(new Bun.Glob("*.json").scanSync(input)).sort();
  if (names.length !== sources.size) throw new Error("Review the dashboard list in panels.ts.");
  const dashboards = new Map<string, Dashboard>();
  for (const name of names) {
    const dashboard: Dashboard = await Bun.file(join(input, name)).json();
    if (Bun.SHA256.hash(JSON.stringify(dashboard), "hex") !== sources.get(name)) {
      throw new Error(
        `${name} changed. Review the queries and update panels.ts before generating.`,
      );
    }
    convert(dashboard);
    dashboards.set(name, dashboard);
  }
  return dashboards;
}

// /api/ds/query runs backend macros, but not Grafana's browser-side interpolation.
function grafanaRequest(dashboards: Map<string, Dashboard>) {
  const queries = [];
  for (const dashboard of dashboards.values()) {
    const signal = dashboard.templating.list.find((v) => v.name === "signal")?.current.value;
    for (const panel of dashboard.panels) {
      for (const target of panel.targets) {
        if (!("rawSql" in target)) throw new Error(`Convert panel ${panel.id} to SQL.`);
        let rawSql = target.rawSql.replaceAll("$__interval", "30s");
        if (signal) rawSql = rawSql.replaceAll(signalVariable, `'${signal.replaceAll("'", "''")}'`);
        queries.push({
          ...target,
          refId: `${panel.id}${target.refId}`,
          rawSql,
          intervalMs: 30000,
          maxDataPoints: 120,
        });
      }
    }
  }
  return { from: "now-1h", to: "now", queries };
}

if (import.meta.path === Bun.main) {
  const args = Bun.argv.slice(2);
  const check = args[0] === "--check";
  if (args.length && (!check || args.length !== 1))
    throw new Error("Run bun scripts/panels.ts [--check].");
  const dashboards = await generate();
  for (const [name, dashboard] of dashboards) {
    const path = join(output, name);
    const json = `${JSON.stringify(dashboard, null, 2)}\n`;
    if (!check) await Bun.write(path, json);
    else if (!(await Bun.file(path).exists()) || (await Bun.file(path).text()) !== json) {
      throw new Error(
        `${name} is missing or stale. Run bun scripts/panels.ts before appliance startup.`,
      );
    }
  }
  if (check) {
    for (const name of new Bun.Glob("**/*.json").scanSync({ cwd: output, dot: true })) {
      if (!dashboards.has(name))
        throw new Error(`Move unexpected dashboard ${name} out of ${output}.`);
    }
    console.log(JSON.stringify(grafanaRequest(dashboards)));
  }
}
