const frames = `
function restart() {
  st.samples = [];
  st.lastEmit = 0;
  st.previous = null;
}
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

export const energy = `${frames}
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
  if (gap || (!(kw >= 0) && prev)) restart();
  if (!(kw >= 0)) delete st.data[name];
  else st.data[name] = a;
}
function publish() {
  if (!frame(required)) return;
  var drive = st.data.vfd_001, full = !!drive && fresh(drive.t);
  var names = full ? assets : required, prod = 0, util = 0;
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    if (line.indexOf(name) >= 0) prod += st.data[name].kw;
    else util += st.data[name].kw;
  }
  if (st.previous && (st.previous.full !== full || st.now - st.previous.t >= MAX_AGE)) restart();
  var prev = st.previous, dt = prev ? (st.now - prev.t) / 7200000 : 0;
  var p = prev ? prev.p + (prev.prod + prod) * dt : 0;
  var u = prev ? prev.u + (prev.util + util) * dt : 0;
  st.previous = { t: st.now, full: full, p: p, u: u, prod: prod, util: util };
  var good = st.data.robot_pack.good;
  var first = full && typeof good === "number" && good >= 0 && baseline({ t: st.now, kwh: p + u, good: good });
  if (st.now - (st.lastEmit || 0) < 15000) return;
  for (var j = 0; j < names.length; j++) put("kw_" + names[j], st.data[names[j]].kw, 2);
  result.coverage = full ? "complete" : "partial";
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

export const oee = `${frames}
function observe(name, ts, m, gap) {
  var prev = st.data[name];
  var a = { t: ts, planned: num(m.scheduled_time_s), run: num(m.time_running_s),
    good: num(m.good_count), scrap: num(m.scrap_count), ideal: num(m.ideal_cycle_time), state: read(m.state_label) };
  if (!(a.planned >= 0 && a.run >= 0 && a.good >= 0 && a.scrap >= 0 && a.ideal > 0) ||
      ["running", "off_shift", "down_unplanned", "down_planned", "blocked", "starved", "idle"].indexOf(a.state) < 0) {
    delete st.data[name]; restart(); return;
  }
  if (gap || (prev && (a.planned < prev.planned || a.run < prev.run || a.good < prev.good ||
      a.scrap < prev.scrap || a.ideal !== prev.ideal))) restart();
  st.data[name] = a;
}
function factors(key, planned, run, good, scrap, ideal) {
  var made = good + scrap;
  if (planned > 0) put(key + "_availability", run / planned, 4);
  if (run > 0) put(key + "_performance", ideal * made / run, 4);
  if (made > 0) put(key + "_quality", good / made, 4);
  if (planned > 0 && run > 0 && made > 0) put(key + "_oee", ideal * good / planned, 4);
}
function publish() {
  if (!frame(line)) return;
  var c = st.data.cnc_op10, prev = st.previous, stopped = false;
  for (var i = 0; i < line.length; i++) if (st.data[line[i]].state === "down_unplanned") stopped = true;
  var loss = prev ? prev.loss + (prev.stopped ? c.planned - prev.planned : 0) : 0;
  st.previous = { loss: loss, stopped: stopped, planned: c.planned };
  var counters = {};
  for (var k in st.data) {
    var current = st.data[k];
    counters[k] = { planned: current.planned, run: current.run, good: current.good, scrap: current.scrap };
  }
  var first = baseline({ t: st.now, stations: counters, loss: loss });
  var elapsed = st.now - first.t, planned = c.planned - first.stations.cnc_op10.planned;
  if (elapsed < 60000 || planned <= 0 || st.now - (st.lastEmit || 0) < 15000) return;
  var scrap = 0;
  for (var j = 0; j < line.length; j++) {
    var name = line[j], a = first.stations[name], b = st.data[name];
    factors(name, b.planned - a.planned, b.run - a.run, b.good - a.good, b.scrap - a.scrap, b.ideal);
    scrap += b.scrap - a.scrap;
  }
  var good = st.data.robot_pack.good - first.stations.robot_pack.good;
  factors("line", planned, planned - (loss - first.loss), good, scrap, c.ideal);
  result.good_parts = good;
  result.scrap_parts = scrap;
  put("parts_per_hour", good * 3600000 / elapsed, 1);
  put("window_min", elapsed / 60000, 1);
  result.site = "Detroit";
  result.line = "Line-1";
  result.timestamp = st.lastEmit = st.now;
}
`;
