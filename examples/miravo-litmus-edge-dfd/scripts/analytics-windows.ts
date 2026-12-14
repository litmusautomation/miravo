import { conveyorClock } from "./analytics-condition";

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

export const energy = `${frames(4)}
${conveyorClock}
var required = line.concat(["chiller_001", "compressor_001"]);
function observe(name, ts, m, gap) {
  var kw = num(m.power_draw);
  if (name === "vfd_001") kw = num(m.output_power);
  if (name === "compressor_001" || name === "conveyor_inspect") kw = num(m.motor_current) * Math.sqrt(3) * 400 * 0.86 / 1000;
  var prev = st.data[name];
  if (name === "conveyor_inspect") {
    var tick = conveyorTick(m);
    if (prev && ts - prev.t >= MAX_AGE) gap = true;
    if (tick === "repeat" && prev && !gap && kw >= 0) return;
    if (tick !== "advanced") kw = NaN;
  }
  var a = { t: ts, kw: kw };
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
  st.previous = { version: 4, full: full, epoch: st.previous ? st.previous.epoch : Math.floor(st.now) };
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

export const oee = `${frames(7)}
${conveyorClock}
function observe(name, ts, m, gap) {
  var prev = st.data[name];
  var tick = name === "conveyor_inspect" ? conveyorTick(m) : "advanced";
  var a = { t: ts, planned: num(m.scheduled_time_s), run: num(m.time_running_s),
    good: num(m.good_count), scrap: num(m.scrap_count), ideal: num(m.ideal_cycle_time), state: read(m.state_label) };
  if (!(a.planned >= 0 && a.run >= 0 && a.good >= 0 && a.scrap >= 0 && a.ideal > 0) ||
      ["running", "off_shift", "down_unplanned", "down_planned", "blocked", "starved", "idle"].indexOf(a.state) < 0) {
    delete st.data[name]; restart(); return;
  }
  if (tick === "repeat") {
    if (prev && ts - prev.t >= MAX_AGE) { delete st.data[name]; restart(); }
    return;
  }
  if (tick !== "advanced") { delete st.data[name]; restart(); return; }
  if (gap || (prev && (ts - prev.t >= MAX_AGE || a.planned < prev.planned || a.run < prev.run || a.good < prev.good ||
      a.scrap < prev.scrap || a.ideal !== prev.ideal))) {
    restart(); prev = null;
  }
  var trace = prev && prev.trace || [], last = trace[trace.length - 1];
  var lost = num(m.time_down_unplanned_s);
  if (!(lost >= 0)) lost = m.time_down_unplanned_s === undefined && (!last || last.lost === undefined) ? undefined : null;
  if (last && a.planned === last.planned && lost === last.lost) trace.pop();
  trace.push({ planned: a.planned, run: a.run, good: a.good, scrap: a.scrap, down: a.state === "down_unplanned", lost: lost });
  if (trace.length > 16) trace.shift();
  a.trace = trace;
  st.data[name] = a;
}
function locateLoss(a, b, spans) {
  var width = b.planned - a.planned;
  if (a.lost === undefined && b.lost === undefined) {
    if (a.down) spans.push([a.planned, b.planned]);
    return true;
  }
  if (typeof a.lost !== "number" || typeof b.lost !== "number") return false;
  var delta = b.lost - a.lost;
  if (delta < 0 || (delta > 0 && delta + (b.run - a.run) > width + 1e-6)) return false;
  if (!a.down && !b.down) return delta === 0;
  if (a.down && b.down && Math.abs(delta - width) > 1e-6) return false;
  // A single observed edge anchors loss to the down end of the poll interval.
  if (a.down) spans.push([a.planned, Math.min(b.planned, a.planned + delta)]);
  else if (b.down) spans.push([Math.max(a.planned, b.planned - delta), b.planned]);
  return true;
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
  var start = 0, end = Infinity;
  for (var k in st.data) {
    var sample = st.data[k];
    if (!sample.trace) { restart(); return; }
    start = Math.max(start, sample.trace[0].planned);
    end = Math.min(end, sample.planned);
  }
  if (start > end) { restart(); return; }
  if (!frame(line)) return;
  var c = st.data.cnc_op10, counters = {}, spans = [];
  var uncertain = st.previous ? st.previous.uncertain : 0;
  for (var id in st.data) {
    var trace = st.data[id].trace;
    if (st.previous && trace[0].planned > st.previous.end) restart();
    // Locate the whole edge before clipping it, but defer counts beyond the common cutoff.
    while (trace.length > 1) {
      if (trace[0].planned === end && trace[1].planned > end) break;
      if (!locateLoss(trace[0], trace[1], spans)) uncertain++;
      if (trace[1].planned > end) break;
      trace.shift();
    }
    counters[id] = trace[0];
  }
  var loss = lossThrough(end, spans);
  st.previous = { version: 7, end: end, loss: loss, uncertain: uncertain };
  var first = baseline({ t: st.now, stations: counters, loss: loss, end: end, uncertain: uncertain });
  if (first.uncertain !== uncertain) {
    var i = 1;
    while (i < st.samples.length && st.samples[i].uncertain !== uncertain) i++;
    var clean = st.samples[i];
    if (clean && st.now - clean.t >= 60000 && end > clean.end) {
      st.samples.splice(0, i);
      first = clean;
    }
  }
  var elapsed = st.now - first.t, planned = end - first.end;
  if (elapsed < 60000 || planned <= 0 || st.now - (st.lastEmit || 0) < 15000) return;
  var scrap = 0, run = first.uncertain === uncertain ? planned - (loss - first.loss) : null;
  for (var j = 0; j < line.length; j++) {
    var name = line[j], a = first.stations[name], b = counters[name];
    factors(name, b.planned - a.planned, b.run - a.run, b.good - a.good, b.scrap - a.scrap, st.data[name].ideal);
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
