const rms = `function rms(m) {
  var x = num(m.vibration_x), y = num(m.vibration_y), z = num(m.vibration_z);
  return Math.sqrt((x * x + y * y + z * z) / 3);
}`;

const heartbeat = `function heartbeat(state, m) {
  var elapsed = num(m.elapsed_s), last = state.elapsed;
  if (!(elapsed >= 0)) return false;
  state.elapsed = elapsed;
  return last === undefined || elapsed > last;
}`;

export function measurement(asset: string, signal: string) {
  const vibration = signal === "vibration_rms";
  const pump = asset === "pump-coolant";
  return `${vibration ? rms : pump ? heartbeat : ""}
var p = values[inputProcessors()[0]], ts = p && num(p.timestamp);
var last = JSON.parse(variableGet(stateName) || "{}");
if (p && fresh(ts) && ts > (last.timestamp || 0)) {
  var m = good(p) && p.measurements || {}, value = ${vibration ? "rms(m)" : `num(m.${signal})`};
  last.timestamp = ts;
  if (${pump ? "heartbeat(last, m) && " : ""}isFinite(value)) {
    result.asset = "${asset}";
    result.signal = "${signal}";
    result.value = value;
    result.timestamp = ts;
    result.datatype = "float64";
  }
  variableSet(stateName, JSON.stringify(last));
}
`;
}

export const conveyorTick = `function conveyorTick(m) {
  var last = st.conveyor || {}, current = {}, tick = "unknown";
  var keys = ["scheduled_time_s", "time_down_planned_s", "time_off_shift_s"];
  st.conveyor = current;
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i], seconds = num(m[key]);
    if (!(seconds >= 0)) continue;
    current[key] = seconds;
    if (seconds < last[key]) tick = "reset";
    else if (seconds > last[key] && tick !== "reset") tick = "advanced";
    else if (seconds === last[key] && tick === "unknown") tick = "repeat";
  }
  return tick;
}`;

export const conveyorClock = `if (!st.conveyor) delete st.data.conveyor_inspect;
${conveyorTick}`;

export const health = `${rms}
${heartbeat}
${conveyorClock}
function score(x, good, bad) {
  return Math.round(100 * Math.max(0, Math.min(1, 1 - (x - good) / (bad - good))));
}
function vib(x) {
  if (!(x >= 0)) return NaN;
  var pts = [[1.4, 100], [2.8, 75], [4.5, 40], [7.1, 0]];
  if (x <= pts[0][0]) return 100;
  for (var i = 1; i < pts.length; i++) if (x <= pts[i][0]) {
    var a = pts[i - 1], b = pts[i];
    return Math.round(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]));
  }
  return 0;
}
function condition(name, m) {
  switch (name) {
    case "cnc_op10": case "cnc_op20":
      return 0.5 * vib(rms(m)) + 0.3 * score(num(m.bearing_temp), 70, 95) + 0.2 * score(num(m.tool_wear_pct), 60, 100);
    case "press_op40":
      return 0.7 * score(num(m.oil_temperature), 50, 70) + 0.3 * score(num(m.oil_level), 85, 60);
    case "conveyor_inspect":
      return 0.6 * vib(num(m.vibration_bearing)) + 0.4 * score(num(m.head_pulley_temp), 60, 85);
    case "compressor_001":
      return 0.5 * vib(num(m.vibration)) + 0.3 * score(num(m.discharge_temperature), 90, 110) + 0.2 * score(num(m.oil_pressure), 2.5, 1.5);
    case "pump_coolant":
      return 0.6 * vib(num(m.vibration_radial)) + 0.4 * score(num(m.bearing_temperature), 70, 90);
    case "chiller_001":
      return 0.6 * score(Math.abs(num(m.supply_temp) - num(m.supply_target)), 1, 4) + 0.4 * score(num(m.unmet_load_pu), 0, 0.3);
  }
}
function observe(name, ts, m) {
  var h = Math.round(condition(name, m));
  var tick = "advanced";
  if (name === "conveyor_inspect") tick = conveyorTick(m);
  if (name === "pump_coolant") {
    var last = st.elapsed;
    if (!heartbeat(st, m)) tick = num(m.elapsed_s) === last ? "repeat" : "unknown";
  }
  if (tick === "repeat" && isFinite(h)) return;
  if (tick !== "advanced" || !isFinite(h)) { delete st.data[name]; return; }
  st.data[name] = { t: ts, score: h };
}
function publish() {
  if (st.now - (st.lastEmit || 0) < 10000) return;
  var min = 101, worst = "", newest = 0;
  for (var k in st.data) {
    var a = st.data[k], h = a.score;
    if (!fresh(a.t) || a.t <= st.lastEmit) continue;
    result["health_" + k] = h;
    result["band_" + k] = h >= 80 ? 0 : h >= 60 ? 1 : h >= 40 ? 2 : 3;
    if (h < min) { min = h; worst = k; }
    newest = Math.max(newest, a.t);
  }
  if (!worst) return;
  result.health_min = min;
  result.worst_asset = worst.replace(/_/g, "-");
  result.timestamp = st.lastEmit = newest;
}
`;

const decimal = `function real(x) { return x % 1 === 0 ? x + 1e-6 : x; }`;

export const forecast = `${rms}
${decimal}
function trend(points) {
  var n = points.length, mean = 0, xx = 0, xy = 0, error = 0, center = (n - 1) / 2;
  if (n < 20) return null;
  for (var i = 0; i < n; i++) {
    var x = i - center;
    mean += points[i] / n;
    xx += x * x;
    xy += x * points[i];
  }
  var slope = xy / xx;
  for (var j = 0; j < n; j++) {
    var residual = points[j] - mean - slope * (j - center);
    error += residual * residual;
  }
  var se = Math.sqrt(error / ((n - 2) * xx));
  return Math.abs(slope) > 3 * se ? slope * 60 : null;
}
function observe(name, ts, m, gap) {
  var s = st.data[name], wear = num(m.tool_wear_pct), v = rms(m), state = read(m.state_label);
  if (gap || (s && wear < s.wear) || state === "down_planned" || state === "down_unplanned") {
    delete st.data[name]; s = null;
  }
  if (state !== "running" || !isFinite(v) || !(wear >= 0 && wear <= 100)) {
    if (s) s.active = false;
    return;
  }
  var bucket = Math.floor(ts / 60000);
  if (!s || ts - s.t >= 60000) s = { points: [], bucket: bucket, n: 0, sum: 0 };
  if (s.bucket !== bucket) {
    if (s.n >= 20) s.points.push(s.sum / s.n);
    else s.points = [];
    if (s.points.length > 90) s.points.shift();
    s.bucket = bucket; s.sum = 0; s.n = 0;
  }
  s.sum += v; s.n++;
  s.t = ts; s.active = true; s.vib = v; s.wear = wear;
  st.data[name] = s;
}
function publish() {
  if (st.now - (st.lastEmit || 0) < 30000) return;
  var newest = 0;
  for (var k in st.data) {
    var s = st.data[k];
    if (!s.active || !fresh(s.t) || s.t <= st.lastEmit) continue;
    result[k + "_vibration_rms"] = real(Math.round(s.vib * 1000) / 1000);
    result[k + "_tool_wear_pct"] = real(Math.round(s.wear * 100) / 100);
    result[k + "_history_min"] = s.points.length;
    var slope = trend(s.points);
    var rounded = slope === null ? 0 : Math.round(slope * 10000) / 10000;
    if (rounded !== 0) result[k + "_vibration_trend_per_h"] = real(rounded);
    newest = Math.max(newest, s.t);
  }
  if (!newest) return;
  // No calibrated lifetime model: absent hours fields map to SQL NULL.
  result.model = "ols-90min-trend-only";
  result.timestamp = st.lastEmit = newest;
}
`;

export const anomaly = `${decimal}
var ids = inputProcessors(), changed = false, last = JSON.parse(variableGet(stateName) || "{}");
for (var i = 0; i < ids.length; i++) {
  var a = values[ids[i]];
  if (!a || !good(a) || !a.asset || !a.signal) continue;
  var ts = num(a.timestamp);
  if (!fresh(ts) || ts <= last[ids[i]]) continue;
  last[ids[i]] = ts;
  changed = true;
  var value = num(a.value), avg = num(a.movingAverage), hi = num(a.upperLimit), lo = num(a.lowerLimit);
  var sd = num(a.movingStandardDeviation);
  if (!isFinite(value) || !(lo <= avg && avg <= hi && sd >= 0)) continue;
  result.source = a.asset + "/" + a.signal;
  result.asset = a.asset; result.signal = a.signal;
  result.value = real(value); result.moving_average = real(avg);
  result.upper_limit = real(hi); result.lower_limit = real(lo);
  result.anomaly = (value > hi || value < lo) && sd > 0 ? 1 : 0;
  result.timestamp = ts;
  break;
}
if (changed) variableSet(stateName, JSON.stringify(last));
`;
