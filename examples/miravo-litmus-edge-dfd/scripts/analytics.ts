import { anomaly, forecast, health, measurement } from "./analytics-condition";
import { correlate, downtime } from "./analytics-events";
import { energy, oee } from "./analytics-windows";

const stations = [
  "cnc_op10",
  "cnc_op20",
  "robot_transfer",
  "press_op40",
  "conveyor_inspect",
  "robot_pack",
];

const inputs = `var clock = Date.now(), MAX_AGE = 3000, measurementFloor = 0;
function fresh(t) { return t > clock - MAX_AGE && t <= clock + 1000; }
function good(p) {
  return (p.quality === undefined || /^(good|ok)$/i.test(String(p.quality))) && !p.error && !p.stale;
}
function read(v) {
  if (typeof v === "string" && v.charAt(0) === "{") {
    try { v = JSON.parse(v); } catch (e) { return null; }
  }
  if (v && typeof v === "object") {
    if (!good(v)) return null;
    if (v.timestamp !== undefined) {
      var measured = Number(v.timestamp);
      if (!fresh(measured) || measured < measurementFloor) return null;
    }
    return v.value;
  }
  return v;
}
function num(v) {
  v = read(v);
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return NaN;
  return isFinite(Number(v)) ? Number(v) : NaN;
}
`;

const variables = new Set<string>();
function persistent(variable: string, body: string) {
  if (variables.has(variable))
    throw new Error(`Duplicate ${variable}. Give each writer its own variable.`);
  variables.add(variable);
  return `${inputs}var stateName = "${variable}";\n${body}`;
}

function sensor(asset: string, signal: string) {
  return persistent(`anomaly_${asset.replaceAll("-", "_")}`, measurement(asset, signal));
}

function tracking(variable: string, assets: string[], body: string) {
  return persistent(
    variable,
    `
var assets = ${JSON.stringify(assets)}, line = ${JSON.stringify(stations)};
var st = JSON.parse(variableGet(stateName) || "{}");
function reset(run, retired) { return { run: run, retired: retired, seen: {}, data: {}, now: 0 }; }
if (!st.seen) st = reset("", []);
${body}
var ids = inputProcessors(), changed = false;
for (var i = 0; i < ids.length; i++) {
  var p = values[ids[i]];
  if (!p || !p.metadata) continue;
  var name = String(p.metadata.asset).replace(/-/g, "_"), ts = num(p.timestamp);
  if (assets.indexOf(name) < 0 || !fresh(ts) || ts <= st.seen[name]) continue;
  var m = good(p) && p.measurements || {};
  var id = read(m.run_id), station = line.indexOf(name) >= 0;
  if (station && typeof id === "string" && id.trim()) {
    if (st.retired.indexOf(id) >= 0) continue;
    if (st.run && id !== st.run) {
      if (ts < st.lineTime) continue;
      var old = st;
      st = reset(id, old.retired.concat(old.run).slice(-8));
      st.seen = old.seen;
      st.elapsed = old.elapsed;
      st.boundary = ts;
    }
    st.run = id;
    st.lineTime = Math.max(st.lineTime || 0, ts);
  } else if (station) m = {};
  else if (ts < st.boundary) continue;
  var gap = st.seen[name] && ts - st.seen[name] >= MAX_AGE;
  st.seen[name] = ts;
  st.now = Math.max(st.now, ts);
  measurementFloor = station ? 0 : st.boundary || 0;
  observe(name, ts, m, gap);
  measurementFloor = 0;
  changed = true;
}
if (changed) {
  publish();
  variableSet(stateName, JSON.stringify(st));
}
`,
  );
}

export const scripts = new Map([
  ["op10-vib", sensor("cnc-op10", "vibration_rms")],
  ["op20-vib", sensor("cnc-op20", "vibration_rms")],
  ["compressor-vib", sensor("compressor-001", "vibration")],
  ["pump-vib", sensor("pump-coolant", "vibration_radial")],
  ["chiller-supply-temp", sensor("chiller-001", "supply_temp")],
  ["op40-oil-temp", sensor("press-op40", "oil_temperature")],
  ["flag-anomaly", persistent("anomaly_seen", anomaly)],
  ["forecast", tracking("predictive_state", ["cnc_op10", "cnc_op20"], forecast)],
  [
    "health-score",
    tracking(
      "health_state",
      [
        "cnc_op10",
        "cnc_op20",
        "press_op40",
        "conveyor_inspect",
        "compressor_001",
        "pump_coolant",
        "chiller_001",
      ],
      health,
    ),
  ],
  [
    "energy-calc",
    tracking("energy_state", [...stations, "compressor_001", "chiller_001", "vfd_001"], energy),
  ],
  ["oee-calc", tracking("line1_oee_state", stations, oee)],
  ["stop-tracker", tracking("downtime_state", stations, downtime)],
  [
    "correlate",
    tracking(
      "cascade_state",
      ["compressor_001", "robot_transfer", "press_op40", "robot_pack"],
      correlate,
    ),
  ],
]);

if (import.meta.main) {
  const path = `${import.meta.dir}/../le-setup/le-template.json`;
  const template = await Bun.file(path).json();
  template.analytics2.Variables = [...variables].sort().map((UniqueName) => ({
    DBValue: "{}",
    DataType: "STRING",
    IsPersistent: true,
    IsReadWrite: true,
    UniqueName,
  }));
  const processors = template.analytics2.Processors;
  const calc = processors.find((p: { Name: string }) => p.Name === "oee-calc");
  const gate = processors.find(
    (p: { Name: string; InputEvents: string[] }) =>
      p.Name === "has-kpi" && p.InputEvents.includes(calc?.ID),
  );
  if (!gate) throw new Error("Missing OEE switch. Restore the has-kpi wiring.");
  gate.Config.settings.field_name = gate.State.field_name = "timestamp";
  const remaining = new Map(scripts);
  for (const processor of processors) {
    if (processor.FunctionName !== "JavaScript processor") continue;
    const script = remaining.get(processor.Name);
    if (!script)
      throw new Error(
        `Unexpected processor ${processor.Name}. Check the export before regenerating.`,
      );
    remaining.delete(processor.Name);
    processor.Config.settings.script = script;
    processor.State.script = script;
  }
  if (remaining.size)
    throw new Error(`Missing ${[...remaining.keys()].join(", ")}. Restore the processor wiring.`);
  await Bun.write(path, `${JSON.stringify(template, null, 2)}\n`);
}
