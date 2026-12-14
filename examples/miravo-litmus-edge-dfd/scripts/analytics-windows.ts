const frames = (version: number) => `
function restart() {
  st.samples = [];
  st.lastEmit = 0;
  st.previous = null;
}
if (st.previous && st.previous.version !== ${version}) restart();
function frame(names) {
  for (var i = 0; i < names.length; i++) {
    var k = names[i], current = st.data[k];
    if (!current || !fresh(current.t) || current.used) return false;
  }
  for (var j = 0; j < names.length; j++) st.data[names[j]].used = true;
  return true;
}
function baseline(snapshot) {
  if (!st.samples) st.samples = [];
  var last = st.samples[st.samples.length - 1];
  if (!last || snapshot.t - last.t >= 60000) st.samples.push(snapshot);
  while (st.samples.length > 1 && snapshot.t - st.samples[0].t > 3600000) st.samples.shift();
  return st.samples[0];
}
// Edge stores whole numbers as integers and rejects a later change to float.
function put(key, x, digits) {
  if (!isFinite(x)) return;
  var scale = Math.pow(10, digits), r = Math.round(x * scale) / scale;
  result[key] = r % 1 === 0 ? r + 1e-6 : r;
}
`;

export const energy = `${frames(3)}
var required = line.concat(["chiller_001", "compressor_001"]);
function observe(name, ts, m, gap) {
  var kw = num(m.power_draw);
  if (name === "vfd_001") kw = num(m.output_power);
  if (name === "compressor_001" || name === "conveyor_inspect") kw = num(m.motor_current) * Math.sqrt(3) * 400 * 0.86 / 1000;
  var prev = st.data[name], a = { t: ts, kw: kw };
  if (name === "robot_pack") {
    a.good = num(m.good_count);
    if (!(a.good >= 0) || (prev && a.good < prev.good)) st.samples = [];
  }
  var included = name !== "vfd_001" || (st.previous && st.previous.full);
  if (included && (gap || (!(kw >= 0) && prev))) restart();
  if (!(kw >= 0)) delete st.data[name];
  else {
    a.kwh = prev && st.previous ? (prev.kwh || 0) + (prev.kw + kw) * (ts - prev.t) / 7200000 : 0;
    st.data[name] = a;
  }
}
function publish() {
  if (!frame(required)) return;
  var drive = st.data.vfd_001, full = !!drive && fresh(drive.t);
  var names = full ? assets : required, prod = 0, util = 0, p = 0, u = 0;
  if (st.previous && st.previous.full !== full) restart();
  for (var i = 0; i < names.length; i++) {
    var name = names[i], a = st.data[name];
    if (!st.previous) a.kwh = 0;
    if (line.indexOf(name) >= 0) { prod += a.kw; p += a.kwh; }
    else { util += a.kw; u += a.kwh; }
  }
  st.previous = { version: 3, full: full, epoch: st.previous ? st.previous.epoch : Math.floor(st.now) };
  var good = st.data.robot_pack.good;
  var first = full && typeof good === "number" && good >= 0 && baseline({ t: st.now, kwh: p + u, good: good });
  if (st.now - (st.lastEmit || 0) < 15000) return;
  for (var j = 0; j < names.length; j++) put("kw_" + names[j], st.data[names[j]].kw, 2);
  result.coverage = full ? "complete" : "partial";
  result.meter_epoch_ms = st.previous.epoch;
  put("kw_production", prod, 2);
  put("kw_utilities", util, 2);
  put("kw_plant", prod + util, 2);
  put("kwh_production", p, 3);
  put("kwh_utilities", u, 3);
  put("kwh_plant", p + u, 3);
  if (first && st.now - first.t >= 60000 && good > first.good) {
    put("kwh_per_good_part", (p + u - first.kwh) / (good - first.good), 3);
    put("window_min", (st.now - first.t) / 60000, 1);
  }
  result.timestamp = st.lastEmit = st.now;
}
`;

export const oee = `${frames(4)}
function observe(name, ts, m, gap) {
  var prev = st.data[name];
  var a = { t: ts, planned: num(m.scheduled_time_s), run: num(m.time_running_s),
    good: num(m.good_count), scrap: num(m.scrap_count), ideal: num(m.ideal_cycle_time), state: read(m.state_label) };
  if (!(a.planned >= 0 && a.run >= 0 && a.good >= 0 && a.scrap >= 0 && a.ideal > 0) ||
      ["running", "off_shift", "down_unplanned", "down_planned", "blocked", "starved", "idle"].indexOf(a.state) < 0) {
    delete st.data[name]; restart(); return;
  }
  if (gap || (prev && (a.planned < prev.planned || a.run < prev.run || a.good < prev.good ||
      a.scrap < prev.scrap || a.ideal !== prev.ideal))) {
    restart(); prev = null;
  }
  var lost = num(m.time_down_unplanned_s), down = a.state === "down_unplanned";
  a.uncertain = prev && prev.uncertain || 0;
  if (m.time_down_unplanned_s !== undefined || (prev && prev.lost !== undefined)) {
    a.lost = lost >= 0 ? lost : null;
    if (prev && (a.lost === null || typeof prev.lost !== "number" || lost < prev.lost ||
        (lost > prev.lost && !down && prev.state !== "down_unplanned"))) a.uncertain++;
  }
  var trace = prev && prev.trace || [];
  if (prev && a.planned === prev.planned) trace.pop();
  trace.push({ planned: a.planned, run: a.run, good: a.good, scrap: a.scrap, down: down, uncertain: a.uncertain });
  if (trace.length > 16) trace.shift();
  a.trace = trace;
  st.data[name] = a;
}
function lossThrough(end, spans) {
  if (!st.previous) return 0;
  var cursor = st.previous.end, loss = st.previous.loss;
  spans.sort(function (a, b) { return a[0] - b[0]; });
  for (var i = 0; i < spans.length; i++) {
    var start = Math.max(cursor, spans[i][0]), stop = Math.min(end, spans[i][1]);
    if (stop > start) { loss += stop - start; cursor = stop; }
  }
  return loss;
}
function factors(key, planned, run, good, scrap, ideal) {
  var made = good + scrap;
  if (made > 0) put(key + "_quality", good / made, 4);
  if (run === null) return;
  if (planned > 0) put(key + "_availability", run / planned, 4);
  if (run > 0) put(key + "_performance", ideal * made / run, 4);
  if (planned > 0 && ((run > 0 && made > 0) || (key === "line" && good === 0))) {
    put(key + "_oee", ideal * good / planned, 4);
  }
}
function publish() {
  if (!frame(line)) return;
  var c = st.data.cnc_op10, counters = {}, spans = [], end = c.planned;
  for (var k in st.data) end = Math.min(end, st.data[k].planned);
  for (var id in st.data) {
    var trace = st.data[id].trace;
    if (!trace || trace[0].planned > end) { restart(); return; }
    if (st.previous && trace[0].planned > st.previous.end) restart();
    // Keep the last observation at or before the shared cutoff, plus later transitions.
    while (trace.length > 1 && trace[1].planned <= end) {
      var prior = trace.shift();
      if (prior.down) spans.push([prior.planned, trace[0].planned]);
    }
    if (trace[0].down) spans.push([trace[0].planned, end]);
    counters[id] = trace[0];
  }
  var loss = lossThrough(end, spans);
  st.previous = { version: 4, end: end, loss: loss };
  var first = baseline({ t: st.now, stations: counters, loss: loss, end: end });
  var elapsed = st.now - first.t, planned = end - first.end;
  if (elapsed < 60000 || planned <= 0 || st.now - (st.lastEmit || 0) < 15000) return;
  var scrap = 0, run = planned - (loss - first.loss);
  for (var j = 0; j < line.length; j++) {
    var name = line[j], a = first.stations[name], b = counters[name];
    factors(name, b.planned - a.planned, b.run - a.run, b.good - a.good, b.scrap - a.scrap, st.data[name].ideal);
    if (a.uncertain !== b.uncertain) run = null;
    scrap += b.scrap - a.scrap;
  }
  var good = counters.robot_pack.good - first.stations.robot_pack.good;
  factors("line", planned, run, good, scrap, c.ideal);
  result.good_parts = good;
  result.scrap_parts = scrap;
  put("parts_per_hour", good * 3600000 / elapsed, 1);
  put("window_min", elapsed / 60000, 1);
  result.site = "Detroit";
  result.line = "Line-1";
  result.timestamp = st.lastEmit = st.now;
}
`;
