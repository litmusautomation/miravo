import { conveyorTick } from "./analytics-condition";

const labels = `function label(m) {
  var value = read(m.state_label);
  return ["running", "off_shift", "down_unplanned", "down_planned", "blocked", "starved", "idle"].indexOf(value) >= 0 ? value : null;
}`;

export const downtime = `${labels}
${conveyorTick}
var delay = { down_unplanned: 0, down_planned: 0, starved: 30000, blocked: 30000, idle: 30000 };
function enqueue(name, s, end) {
  if (!st.pending) st.pending = [];
  var station = name.replace(/_/g, "-");
  st.pending.push({
    event_id: station + "-" + s.start, status: end ? "closed" : "open",
    category: s.label, reason: (end && s.gap ? "unobserved:" : "") + s.reason,
    started_ms: s.start, ended_ms: end,
    duration_s: end && !s.gap ? Math.round((end - s.start) / 100) / 10 : null,
    site: "Detroit", area: "Production", line: "Line-1", station: station
  });
}
function observe(name, ts, m, gap) {
  var state = label(m), s = st.data[name];
  if (name === "conveyor_inspect") {
    var tick = conveyorTick(m);
    if (!st.conveyorAt || ts - st.conveyorAt >= MAX_AGE) gap = true;
    if (tick === "repeat" && state && !gap) return;
    if (tick === "advanced") st.conveyorAt = ts;
    else state = null;
  }
  if (gap || !state) {
    if (s && s.open) s.gap = true;
    else { delete st.data[name]; s = null; }
  }
  if (!state) return;
  var reason = read(m.stop_reason);
  if (typeof reason !== "string" || !reason.trim() || reason === "none") reason = null;
  if (!s || s.label !== state || (reason && reason !== s.reason)) {
    if (s && s.open) enqueue(name, s, ts);
    s = { label: state, start: ts, reason: reason || state };
    st.data[name] = s;
  }
  if (!s.open && ts - s.start >= delay[state]) {
    enqueue(name, s, null);
    s.open = true;
  }
}
function publish() {
  if (!st.pending || !st.pending.length) return;
  var event = st.pending.shift();
  for (var key in event) result[key] = event[key];
}
`;

export const correlate = `${labels}
function observe(name, ts, m, gap) {
  if (name === "compressor_001") {
    var bar = num(m.header_pressure);
    if (st.open && (gap || !(bar >= 0))) st.open.gap = true;
    if (!(bar >= 0)) { delete st.air; return; }
    var prev = !gap && st.air;
    st.air = { bar: bar, t: ts };
    if (bar >= 6 && bar < 6.5 && prev && prev.bar > bar) {
      st.air.approach = { from: prev.t, to: ts };
    }
    if (bar < 6) {
      st.air.low = prev && prev.low || ts;
      if (prev && prev.approach && fresh(prev.approach.from)) st.air.approach = prev.approach;
    }
    if (bar >= 6.5) st.air.high = prev && prev.high || ts;
    return;
  }
  var state = label(m), last = !gap && st.data[name];
  if (st.open && st.open.affected.indexOf(name) >= 0 && (gap || !state)) st.open.gap = true;
  if (!state) { delete st.data[name]; return; }
  var current = { t: ts, label: state };
  if (state === "down_unplanned" && last) {
    current.stop = last.label === "down_unplanned" ? last.stop : last.label === "off_shift" || last.label === "down_planned" ? null : ts;
  }
  st.data[name] = current;
}
function transition(status, ended) {
  var event = st.open;
  result.event_id = "air-" + event.start;
  result.status = status;
  result.site = "Detroit";
  result.root_asset = "compressor-001";
  result.root_signal = "header_pressure";
  result.root_value = Math.round(event.min * 100) / 100;
  result.affected_assets = event.affected.join(", ").replace(/_/g, "-");
  result.started_ms = event.start;
  result.ended_ms = ended;
  result.duration_s = ended && !event.gap ? Math.round((ended - event.start) / 100) / 10 : null;
  result.lost_parts = null;
  result.summary = (ended && event.gap ? "unobserved:" : "") +
    "Suspected air constraint: low header pressure and unplanned stop; cause unconfirmed." +
    (ended ? " Pressure recovered and affected stations observed running." : "");
}
function publish() {
  var air = st.air;
  if (!air || !fresh(air.t)) return;
  if (air.low) {
    var opening = !st.open, approach = air.approach;
    for (var k in st.data) {
      var a = st.data[k];
      if (!fresh(a.t) || !a.stop || a.stop - air.t > 1500) continue;
      // The Modbus poll can trail a robot stop by one second during a measured decline.
      if (a.stop < air.low && !(approach && fresh(approach.from) && approach.to < a.stop && air.low - a.stop <= 1000)) continue;
      if (!st.open) st.open = { start: Math.max(a.stop, air.low), min: air.bar, affected: [] };
      if (st.open.affected.indexOf(k) < 0) st.open.affected.push(k);
    }
    if (st.open) st.open.min = Math.min(st.open.min, air.bar);
    if (opening && st.open) transition("open", null);
  }
  if (!st.open || !air.high || air.t - air.high < 500) return;
  for (var j = 0; j < st.open.affected.length; j++) {
    var station = st.data[st.open.affected[j]];
    if (!station || !fresh(station.t) || station.t < air.high || station.label !== "running") return;
  }
  transition("closed", st.now);
  delete st.open;
}
`;
