(() => {
  const SVG = "http://www.w3.org/2000/svg";
  const NODE = 64;
  const COL = 160;
  const ROW = 156;
  const PAD = 40;
  const AREA_HEAD = 72;
  const HISTORY = 600;
  const MEASURED_FLOW = new Set([
    "flow",
    "flow_rate",
    "flowrate",
    "inflow_rate",
    "outflow_rate",
    "gas_flow",
    "actual_flow",
    "actual_flow_rate",
    "measured_flow",
    "measured_flow_rate",
    "discharge_flow",
    "fuel_flow",
    "makeup_rate",
    "primary_flow",
    "forward_flow_m3h",
    "supply_airflow",
  ]);
  const TONES = {
    running: "running",
    idle: "waiting",
    starved: "waiting",
    blocked: "waiting",
    off_shift: "stopped",
    down_planned: "stopped",
    down_unplanned: "fault",
  };
  const LINK_TEXT = {
    connecting: "Connecting",
    live: "Live",
    paused: "Paused",
    stale: "No data",
    disconnected: "Disconnected",
  };

  const SYMBOLS = {
    pump: '<circle class="mp-s" cx="24" cy="25" r="16"/><path class="mp-l" d="M24 9 H40 V15 M12 45 H36 M18 40 L16 45 M30 40 L32 45"/><circle class="mp-k" cx="24" cy="25" r="2"/>',
    tank: '<rect class="mp-s" x="12" y="4" width="24" height="40" rx="10"/><rect class="mp-level" x="12" y="4" width="24" height="40" rx="10"/>',
    valve:
      '<path class="mp-s" d="M6 16 L42 32 V16 L6 32 Z"/><path class="mp-l" d="M24 24 V10 M17 10 H31"/>',
    "heat-exchanger":
      '<circle class="mp-s" cx="24" cy="24" r="17"/><path class="mp-l" d="M3 24 H11 L16 16 L24 32 L32 16 L37 24 H45"/>',
    mixer:
      '<rect class="mp-s" x="10" y="9" width="28" height="35" rx="9"/><path class="mp-l" d="M24 3 V30 M16 34 L24 30 L32 34"/>',
    filter:
      '<rect class="mp-s" x="11" y="5" width="26" height="38" rx="4"/><path class="mp-l mp-dash" d="M15 39 L33 9"/>',
    compressor:
      '<circle class="mp-s" cx="24" cy="24" r="18"/><path class="mp-l" d="M8 16 L40 20 M8 32 L40 28"/>',
    chiller:
      '<rect class="mp-s" x="5" y="9" width="38" height="30" rx="4"/><path class="mp-l" d="M24 15 V33 M16 19 L32 29 M16 29 L32 19"/>',
    boiler:
      '<rect class="mp-s" x="10" y="4" width="28" height="40" rx="6"/><path class="mp-l" d="M24 37 C19 34 18 29 22 23 C23 27 25 28 27 26 C30 30 29 35 24 37 Z M10 14 H38"/>',
    fan: '<circle class="mp-s" cx="24" cy="24" r="18"/><g class="mp-spin"><path class="mp-l" d="M24 24 C22 17 24 12 28 11 C30 16 28 21 24 24 Z M24 24 C31 22 36 24 37 28 C32 30 27 28 24 24 Z M24 24 C26 31 24 36 20 37 C18 32 20 27 24 24 Z M24 24 C17 26 12 24 11 20 C16 18 21 20 24 24 Z"/></g>',
    conveyor:
      '<rect class="mp-s" x="4" y="17" width="40" height="14" rx="7"/><circle class="mp-l" cx="11" cy="24" r="3"/><circle class="mp-l" cx="24" cy="24" r="3"/><circle class="mp-l" cx="37" cy="24" r="3"/><path class="mp-l" d="M14 31 V42 M34 31 V42 M9 42 H39"/>',
    station:
      '<rect class="mp-s" x="7" y="7" width="34" height="34" rx="4"/><path class="mp-l" d="M24 13 V24 M19 19 L24 24 L29 19 M14 32 H34"/>',
    robot:
      '<rect class="mp-s" x="10" y="38" width="20" height="6" rx="2"/><circle class="mp-s" cx="20" cy="31" r="4"/><path class="mp-l" d="M22 27 L28 18"/><circle class="mp-s" cx="30" cy="14" r="4"/><path class="mp-l" d="M34 14 H39 M39 9 V19 M39 9 H43 M39 19 H43"/>',
    cnc: '<rect class="mp-s" x="5" y="7" width="38" height="34" rx="4"/><rect class="mp-l" x="10" y="13" width="20" height="22" rx="2"/><path class="mp-l" d="M20 13 V22 M18 25 H22 M35 15 H38 M35 21 H38 M35 27 H38"/>',
    press:
      '<path class="mp-s" d="M8 44 V8 Q8 5 11 5 H37 Q40 5 40 8 V44"/><path class="mp-l" d="M8 38 H40 M24 5 V15"/><rect class="mp-s" x="16" y="15" width="16" height="9" rx="2"/>',
    oven: '<rect class="mp-s" x="5" y="9" width="38" height="30" rx="4"/><path class="mp-l" d="M15 33 Q12 29 15 25 Q18 21 15 17 M24 33 Q21 29 24 25 Q27 21 24 17 M33 33 Q30 29 33 25 Q36 21 33 17"/>',
    packer:
      '<path class="mp-s" d="M8 15 L24 7 L40 15 V33 L24 41 L8 33 Z"/><path class="mp-l" d="M8 15 L24 23 L40 15 M24 23 V41"/>',
    sensor:
      '<circle class="mp-s" cx="24" cy="19" r="14"/><path class="mp-l" d="M24 19 L31 12 M24 33 V44 M17 44 H31"/><circle class="mp-k" cx="24" cy="19" r="2"/>',
    motor:
      '<circle class="mp-s" cx="24" cy="24" r="18"/><path class="mp-l" d="M17 31 V17 L24 26 L31 17 V31"/>',
    generator:
      '<circle class="mp-s" cx="24" cy="24" r="18"/><path class="mp-l" d="M13 24 C16 16 20 16 24 24 C28 32 32 32 35 24"/>',
    generic:
      '<rect class="mp-s" x="7" y="7" width="34" height="34" rx="4"/><path class="mp-l" d="M16 24 H32"/>',
  };

  const NAME_HINTS = [
    ["heat-exchanger", ["exchanger", "hx", "radiator", "condenser", "evaporator"]],
    ["compressor", ["compressor"]],
    ["chiller", ["chiller", "cooler", "refrigerat"]],
    ["pump", ["pump"]],
    ["tank", ["tank", "silo", "vessel", "reservoir", "hopper", "buffer", "basin"]],
    ["valve", ["valve", "damper"]],
    ["mixer", ["mixer", "agitator", "reactor", "blender", "fermenter"]],
    ["filter", ["filter", "strainer", "membrane", "clarifier"]],
    ["boiler", ["boiler", "furnace", "heater", "burner"]],
    ["fan", ["fan", "blower", "air-handler", "ahu", "ventilat"]],
    ["conveyor", ["conveyor", "belt"]],
    ["robot", ["robot", "arm", "amr"]],
    ["cnc", ["cnc", "lathe", "mill"]],
    ["press", ["press", "stamp"]],
    ["oven", ["oven", "kiln", "dryer", "autoclave"]],
    ["packer", ["pack", "palletiz", "carton", "wrapper", "case"]],
    ["sensor", ["sensor", "meter", "transmitter", "probe", "gauge"]],
    ["motor", ["motor", "drive", "vfd"]],
    ["generator", ["generator", "genset", "turbine", "ups", "inverter"]],
    ["station", ["filler", "capper", "labeler", "station", "assembly", "weld", "inspect"]],
  ];

  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === false) continue;
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    node.append(...kids.filter((k) => k != null));
    return node;
  }
  function s(tag, attrs, parent) {
    const node = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    if (parent) parent.append(node);
    return node;
  }
  const UNITS = {
    degC: "°C",
    degF: "°F",
    m3: "m³",
    "m3/h": "m³/h",
    "m3/s": "m³/s",
    "m/s2": "m/s²",
    count: "",
  };
  const DECIMALS = {
    pu: 2,
    bar: 2,
    "mm/s": 2,
    "m/s": 2,
    m: 2,
    "m/s2": 2,
    rpm: 0,
    count: 0,
    "count/m3": 0,
    Pa: 0,
    V: 0,
    W: 0,
    kWh: 0,
    s: 0,
    ppm: 0,
    cfm: 0,
    L: 0,
    "kg/h": 0,
    "L/h": 0,
    N: 0,
  };
  function num(value, unit) {
    if (typeof value !== "number") return fmt(value);
    const d = DECIMALS[unit] ?? (unit ? 1 : Number.isInteger(value) ? 0 : 1);
    return value.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmt(value, unit) {
    let text;
    if (typeof value === "number") text = num(value, unit);
    else if (typeof value === "boolean") text = value ? "on" : "off";
    else text = value == null ? "–" : String(value);
    const shown = UNITS[unit] ?? unit;
    return shown ? `${text} ${shown}` : text;
  }
  function clock(seconds) {
    const t = Math.floor(seconds);
    const d = Math.floor(t / 86400);
    const hms = [Math.floor(t / 3600) % 24, Math.floor(t / 60) % 60, t % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
    return d ? `day ${d + 1} ${hms}` : hms;
  }
  const words = (name) => name.replaceAll("_", " ");
  const editable = (v, unit) =>
    typeof v === "number" ? Number(num(v, unit).replaceAll(",", "")) : v;
  function sparkline(svg, samples) {
    svg.replaceChildren();
    if (samples.length < 2) return;
    const vs = samples.map((p) => p.v);
    const lo = Math.min(...vs);
    const span = Math.max(...vs) - lo || 1;
    const d = samples
      .map(
        (p, i) =>
          `${i ? "L" : "M"}${((i / (samples.length - 1)) * 100).toFixed(1)} ${(28 - ((p.v - lo) / span) * 26).toFixed(1)}`,
      )
      .join("");
    s("path", { d }, svg);
  }

  function createReadouts() {
    const last = new WeakMap();
    const pending = new Map();
    let timer;
    function paint(
      node,
      text,
      numeric = true,
      render = () => {
        node.textContent = text;
      },
    ) {
      const now = performance.now();
      const prev = last.get(node);
      pending.delete(node);
      if (numeric && prev && now < prev.at + 1000) {
        pending.set(node, { text, render, due: prev.at + 1000 });
        if (!timer) timer = setTimeout(flush, Math.ceil(prev.at + 1000 - now));
        return;
      }
      if (!prev || prev.text !== text) {
        render();
        last.set(node, { text, at: now });
      }
    }
    function flush() {
      timer = undefined;
      for (const [node, next] of pending) {
        if (!node.isConnected) {
          pending.delete(node);
          continue;
        }
        if (performance.now() >= next.due) paint(node, next.text, true, next.render);
      }
      if (pending.size)
        timer = setTimeout(
          flush,
          Math.max(
            1,
            Math.ceil(Math.min(...[...pending.values()].map((p) => p.due)) - performance.now()),
          ),
        );
    }
    return paint;
  }

  const connectionKey = (url) => `miravo:connection:${new URL(url).href.replace(/\/$/, "")}`;
  function savedConnection(adminUrl) {
    try {
      const saved = JSON.parse(localStorage.getItem(connectionKey(adminUrl)) || "{}");
      return {
        adminUrl,
        viewToken: typeof saved.viewToken === "string" ? saved.viewToken : undefined,
        controlToken: typeof saved.controlToken === "string" ? saved.controlToken : undefined,
      };
    } catch {
      return { adminUrl };
    }
  }

  function createStore(adminUrl, onChange) {
    const st = {
      link: "connecting",
      conn: savedConnection(adminUrl),
      remembered: true,
      snap: null,
      facts: new Map(),
      hist: new Map(),
      alarms: [],
      simTime: 0,
      lastTick: 0,
    };
    const key = (asset, member) => `${asset}\u0000${member}`;
    let ws;
    let epoch = 0;
    let retry;
    let baseline = "";

    function connect() {
      clearTimeout(retry);
      if (ws) {
        ws.onclose = ws.onmessage = null;
        ws.close();
      }
      const id = ++epoch;
      if (!st.snap) {
        st.link = "connecting";
        onChange("link");
      }
      const token = st.conn.viewToken ? `?token=${encodeURIComponent(st.conn.viewToken)}` : "";
      ws = new WebSocket(
        `${st.conn.adminUrl.replace(/\/$/, "").replace(/^http/, "ws")}/api/ws${token}`,
      );
      ws.onmessage = (e) => id === epoch && receive(e.data);
      ws.onclose = () => {
        if (id !== epoch) return;
        st.link = "disconnected";
        onChange("link");
        retry = setTimeout(connect, 2000);
      };
    }

    function receive(raw) {
      let m;
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.type === "runtime:snapshot") load(m.snapshot);
      else if (m.type === "runtime:resync-required") connect();
      else if (m.type === "runtime:tick") tick(m);
      else if (m.type === "runtime:event") event(m.event);
    }

    function load(snap) {
      st.snap = snap;
      st.facts = new Map();
      for (const d of snap.assetDetails)
        for (const m of d.members)
          st.facts.set(key(d.id, m.name), { value: m.value, quality: m.quality, unit: m.unit });
      st.simTime = snap.metrics.core.simulationTimeSeconds;
      const now = new Set(
        snap.state.assets.flatMap((a) => a.activeFaults.map((f) => `${a.id}\u0000${f}`)),
      );
      for (const a of st.alarms)
        if (a.active && !now.has(`${a.asset}\u0000${a.fault}`)) a.active = false;
      for (const k of now) {
        const [asset, fault] = k.split("\u0000");
        if (!st.alarms.some((a) => a.active && a.asset === asset && a.fault === fault)) {
          st.alarms.unshift({ asset, fault, since: st.simTime, active: true });
        }
      }
      st.alarms = trim(st.alarms);
      baseline = `${snap.metrics.core.quarantinedAssetCount}/${snap.metrics.core.circuitBreakerTripsCount}`;
      st.lastTick = Date.now();
      st.link = snap.metrics.core.state === "running" ? "live" : "paused";
      onChange("snapshot");
    }

    function tick(m) {
      if (!st.snap) return;
      const core = m.metrics.core;
      if (`${core.quarantinedAssetCount}/${core.circuitBreakerTripsCount}` !== baseline)
        return connect();
      st.simTime = m.simulationTime;
      st.lastTick = Date.now();
      st.link = "live";
      st.snap.state.lines = m.lines;
      for (const d of m.delta) {
        const k = key(d.assetId, d.memberName);
        const fact = st.facts.get(k);
        if (!fact) continue;
        fact.value = d.value;
        fact.quality = d.quality;
        if (typeof d.value !== "number") continue;
        const samples = st.hist.get(k) || [];
        samples.push({ t: m.simulationTime, v: d.value });
        if (samples.length > HISTORY) samples.shift();
        st.hist.set(k, samples);
      }
      onChange("tick");
    }

    function trim(list) {
      let cleared = 0;
      return list.filter((a) => a.active || cleared++ < 50);
    }

    function event(e) {
      switch (e.kind) {
        case "fault:triggered":
          if (!st.alarms.some((a) => a.active && a.asset === e.assetId && a.fault === e.fault)) {
            st.alarms = trim([
              { asset: e.assetId, fault: e.fault, since: st.simTime, active: true },
              ...st.alarms,
            ]);
          }
          return onChange("alarms");
        case "fault:cleared":
          for (const a of st.alarms)
            if (a.active && a.asset === e.assetId && a.fault === e.fault) a.active = false;
          st.alarms = trim(st.alarms);
          return onChange("alarms");
        case "engine:state":
          st.link = e.to === "running" ? "live" : "paused";
          st.lastTick = Date.now();
          return onChange("link");
        case "asset:created":
        case "asset:removed":
        case "template:loaded":
        case "template:unloaded":
          return connect();
      }
    }

    setInterval(() => {
      const limit = Math.max(5000, 3 * (st.snap?.state.config.tickIntervalMs ?? 1000));
      if (st.link === "live" && Date.now() - st.lastTick > limit) {
        st.link = "stale";
        onChange("link");
      }
    }, 1000);

    st.member = (asset, member) => st.facts.get(key(asset, member));
    st.history = (asset, member) => st.hist.get(key(asset, member)) || [];
    st.setConnection = (conn) => {
      st.conn = conn;
      try {
        const key = connectionKey(conn.adminUrl);
        if (conn.viewToken || conn.controlToken)
          localStorage.setItem(
            key,
            JSON.stringify({ viewToken: conn.viewToken, controlToken: conn.controlToken }),
          );
        else localStorage.removeItem(key);
        st.remembered = true;
      } catch {
        st.remembered = false;
      }
      st.snap = null;
      st.facts = new Map();
      st.hist = new Map();
      st.alarms = [];
      connect();
    };
    st.canControl = () => st.snap?.controlTokenRequired === false || !!st.conn.controlToken;
    st.command = async (body) => {
      try {
        const res = await fetch(`${st.conn.adminUrl.replace(/\/$/, "")}/api/view/commands`, {
          method: "POST",
          credentials: "omit",
          headers: {
            "content-type": "application/json",
            ...(st.conn.controlToken ? { authorization: `Bearer ${st.conn.controlToken}` } : {}),
          },
          body: JSON.stringify(body),
        });
        const out = await res.json().catch(() => ({}));
        if (res.status === 401)
          return {
            ok: false,
            message:
              [out.message, out.error, out.hint].filter((x) => typeof x === "string").join(" ") ||
              "Control token rejected. Paste fresh Connection JSON from 'miravo status --json'.",
          };
        if (res.ok && out.success === true) return { ok: true, message: out.message || "Applied." };
        return {
          ok: false,
          message:
            [out.message, out.error, out.hint].filter((x) => typeof x === "string").join(" ") ||
            `Failed (HTTP ${res.status}).`,
        };
      } catch {
        return { ok: false, message: "Factory unreachable. Check Connection." };
      }
    };
    st.connect = connect;
    return st;
  }

  function facts(store, cfg) {
    const detail = (id) => store.snap?.assetDetails.find((d) => d.id === id);
    const asset = (id) => store.snap?.state.assets.find((a) => a.id === id);
    const station = (id) => {
      for (const line of store.snap?.state.lines || []) {
        const st = line.stations.find((x) => x.id === id);
        if (st) return st;
      }
      return undefined;
    };
    const faults = (id) =>
      store.alarms.filter((a) => a.active && a.asset === id).map((a) => a.fault);
    const label = (id) => {
      const name = cfg.labels?.[id] ?? detail(id)?.name ?? id;
      const prefix = store.snap?.templates.find((t) => t.assetIds.includes(id))?.templateId;
      return name === id && prefix && id.startsWith(`${prefix}-`)
        ? id.slice(prefix.length + 1)
        : name;
    };
    function state(id) {
      if (asset(id)?.isQuarantined) return { tone: "quarantined", text: "quarantined" };
      const f = faults(id);
      if (f.length) return { tone: "fault", text: f.map(words).join(", ") };
      const st = station(id);
      if (st) return { tone: TONES[st.state] || "unknown", text: words(st.state) };
      const running = store.member(id, "running")?.value;
      if (typeof running === "boolean")
        return running
          ? { tone: "running", text: "running" }
          : { tone: "stopped", text: "stopped" };
      return { tone: "unknown", text: "" };
    }
    function healthy(id) {
      return store.link === "live" && !asset(id)?.isQuarantined && faults(id).length === 0;
    }
    function measuredFlow(id) {
      const name = detail(id)?.members.find((m) => MEASURED_FLOW.has(m.name))?.name;
      return name ? store.member(id, name) : undefined;
    }
    function flowing(c) {
      if (c.kind !== "bound" || !healthy(c.from) || !healthy(c.to)) return false;
      return [
        [c.to, c.from],
        [c.from, c.to],
      ].some(([end, other]) =>
        (detail(end)?.inputs || [])
          .filter(
            (p) =>
              p.flow === (end === c.to ? "in" : "out") &&
              p.asset === other &&
              (!p.medium || p.medium === c.medium),
          )
          .some((p) => {
            const m = MEASURED_FLOW.has(p.member)
              ? store.member(other, p.member)
              : measuredFlow(end);
            return m?.quality === "good" && typeof m.value === "number" && m.value > 0;
          }),
      );
    }
    function level(id) {
      const name = detail(id)?.members.find(
        (m) => m.unit === "%" && /level|fill/.test(m.name),
      )?.name;
      const v = name && store.member(id, name)?.value;
      return typeof v === "number" ? Math.max(0, Math.min(100, v)) : undefined;
    }
    function reading(id) {
      const name = detail(id)?.display.headline[0];
      const m = name && store.member(id, name);
      return m ? { text: fmt(m.value, m.unit), degraded: m.quality !== "good" } : undefined;
    }
    return { detail, asset, station, faults, label, state, flowing, level, reading, healthy };
  }

  function symbolFor(id, model, cfg) {
    const ref = cfg.symbols?.[id] ?? cfg.symbols?.[model];
    if (ref) return typeof ref === "string" ? SYMBOLS[ref] || SYMBOLS.generic : ref.svg;
    const name = model.toLowerCase();
    for (const [symbol, hints] of NAME_HINTS)
      if (hints.some((x) => name.includes(x))) return SYMBOLS[symbol];
    return SYMBOLS.generic;
  }

  function fitLabel(node, text, wrap = false) {
    if (node.dataset.text === text) return;
    node.dataset.text = text;
    node.replaceChildren();
    let lines = [text];
    if (wrap && text.length > 22) {
      const breaks = [...text.matchAll(/\s/g)].map((m) => m.index);
      const split = breaks.sort(
        (a, b) => Math.abs(a - text.length / 2) - Math.abs(b - text.length / 2),
      )[0];
      if (split !== undefined) lines = [text.slice(0, split + 1), text.slice(split + 1)];
    }
    lines.forEach((line, i) => {
      const span = s(
        "tspan",
        { x: NODE / 2, y: Number(node.getAttribute("y")) - (lines.length - 1 - i) * 14 },
        node,
      );
      span.textContent = line;
      if (span.getComputedTextLength() > COL - 22) {
        span.setAttribute("textLength", COL - 22);
        span.setAttribute("lengthAdjust", "spacingAndGlyphs");
      }
    });
  }

  function layout(tpl, snap, cfg, canvas) {
    const assets = new Map(snap.state.assets.map((a) => [a.id, a]));
    const names = tpl.areas.map((a) => a.name);
    const order = cfg.layout?.areaOrder || [];
    const areas = [
      ...order.filter((n) => names.includes(n)),
      ...names.filter((n) => !order.includes(n)),
    ];
    const place = (id) => {
      const path = assets.get(id)?.browsePath || [];
      const i = path.findIndex((p) => names.includes(p));
      return i < 0 ? { area: "other", group: "" } : { area: path[i], group: path[i + 1] || "" };
    };
    const ids = tpl.assetIds.filter((id) => assets.has(id));
    if (ids.some((id) => place(id).area === "other")) areas.push("other");

    const links = tpl.connections.map((c) => ({ ...c }));
    for (const line of snap.state.lines) {
      line.stations.forEach((st, i) => {
        const next = line.stations[i + 1];
        if (next && !links.some((c) => c.from === st.id && c.to === next.id)) {
          links.push({
            from: st.id,
            to: next.id,
            medium: "product",
            kind: "line",
            line: line.line,
          });
        }
      });
    }
    const ordering = [...links];
    for (const area of tpl.areas) {
      for (const group of area.lines) {
        const lineIds = ids.filter(
          (id) => place(id).area === area.name && place(id).group === group,
        );
        if (links.some((c) => lineIds.includes(c.from) && lineIds.includes(c.to))) continue;
        for (let i = 1; i < lineIds.length; i++)
          ordering.push({ from: lineIds[i - 1], to: lineIds[i] });
      }
    }
    const inPlant = new Set(ids);
    const plantLinks = ordering.filter(
      (c) => inPlant.has(c.from) && inPlant.has(c.to) && c.from !== c.to,
    );
    const back = new Set();
    const seen = new Map();
    const visit = (id) => {
      seen.set(id, 1);
      for (const c of plantLinks.filter((l) => l.from === id)) {
        if (back.has(c)) continue;
        if (seen.get(c.to) === 1) back.add(c);
        else if (!seen.has(c.to)) visit(c.to);
      }
      seen.set(id, 2);
    };
    const fed = new Set(plantLinks.map((c) => c.to));
    let roots = ids.filter((i) => !fed.has(i));
    if (!roots.length && ids.length) {
      const ups = (i) =>
        plantLinks
          .filter((c) => c.to === i)
          .map((c) => c.from)
          .sort()
          .join();
      roots = ids.filter((i) => ups(i) === ups(ids[0]));
      for (const c of plantLinks) if (roots.includes(c.to)) back.add(c);
    }
    for (const id of [...roots, ...ids]) if (!seen.has(id)) visit(id);
    const columnOf = new Map();
    const column = (id) => {
      if (!columnOf.has(id)) {
        columnOf.set(id, 0);
        const ups = plantLinks.filter((c) => c.to === id && !back.has(c));
        columnOf.set(id, Math.max(0, ...ups.map((c) => column(c.from) + 1)));
      }
      return columnOf.get(id);
    };
    const nodes = new Map();
    const bands = [];
    for (const area of areas) {
      const members = ids.filter((id) => place(id).area === area);
      if (!members.length) continue;
      const declared = tpl.areas.find((a) => a.name === area)?.lines || [];
      const groups = [...new Set([...declared, ...members.map((id) => place(id).group)])];
      const occupied = new Set();
      const placed = [];
      let rows = 1;
      for (const group of groups) {
        const counts = new Map();
        const batch = members
          .filter((id) => place(id).group === group)
          .map((id) => {
            const c = column(id);
            const r = counts.get(c) || 0;
            counts.set(c, r + 1);
            return { id, c, r };
          });
        let base = 0;
        while (batch.some(({ c, r }) => occupied.has(`${c}/${r + base}`))) base++;
        for (const p of batch) {
          p.r += base;
          occupied.add(`${p.c}/${p.r}`);
          rows = Math.max(rows, p.r + 1);
          placed.push(p);
        }
      }
      const first = Math.min(...placed.map((p) => p.c));
      const cols = Math.max(...placed.map((p) => p.c)) - first + 1;
      for (const { id, c, r } of placed) {
        const nudge = cfg.layout?.nudge?.[id] || {};
        nodes.set(id, {
          id,
          x: PAD + (c - first + (nudge.dx || 0)) * COL + (COL - NODE) / 2,
          y: AREA_HEAD + (r + (nudge.dy || 0)) * ROW,
          floor: AREA_HEAD + rows * ROW,
        });
      }
      bands.push({ name: area, x: 0, y: 0, w: PAD * 2 + cols * COL, h: AREA_HEAD + rows * ROW });
    }

    const widest = Math.max(1, ...bands.map((b) => b.w));
    const total = bands.reduce((sum, b) => sum + b.w + 24, 0);
    let packed;
    for (let limit = widest; limit <= total + COL; limit += COL) {
      let x = 0;
      let y = 0;
      let rowHeight = 0;
      let width = 0;
      const candidate = bands.map((band) => {
        if (x && x + band.w > limit) {
          y += rowHeight + 24;
          x = 0;
          rowHeight = 0;
        }
        const next = { ...band, x, y };
        width = Math.max(width, x + band.w);
        x += band.w + 24;
        rowHeight = Math.max(rowHeight, band.h);
        return next;
      });
      const height = y + rowHeight;
      const score = Math.max(width / canvas.width, height / canvas.height);
      if (!packed || score < packed.score) packed = { bands: candidate, width, height, score };
      if (canvas.width <= canvas.height) break;
    }
    for (const band of packed.bands) {
      for (const id of ids.filter((id) => place(id).area === band.name)) {
        const node = nodes.get(id);
        node.x += band.x;
        node.y += band.y;
        node.floor += band.y;
      }
    }

    const media = [...new Set(links.map((c) => c.medium))];
    const pipes = [];
    for (const c of links) {
      const a = nodes.get(c.from);
      const b = nodes.get(c.to);
      if (!a || !b) continue;
      pipes.push({ ...c, back: back.has(c), d: route(a, b, media.indexOf(c.medium) % 4) });
    }
    return { width: packed.width, height: packed.height + 8, bands: packed.bands, nodes, pipes };
  }

  function route(a, b, lane) {
    const ax = a.x + NODE;
    const ay = a.y + NODE / 2;
    const by = b.y + NODE / 2;
    const header = b.x - 22 - lane * 6;
    const nextColumn = b.x > ax && b.x - ax <= COL - NODE + 1;
    if (nextColumn && ay === by) return `M${ax} ${ay}H${b.x}`;
    if (nextColumn) return `M${ax} ${ay}H${header}V${by}H${b.x}`;
    const riser = ax + 22 + lane * 6;
    const floor =
      b.x > ax && a.floor !== b.floor ? Math.min(a.floor, b.floor) : Math.max(a.floor, b.floor);
    const cy = floor - 44 + lane * 6;
    return `M${ax} ${ay}H${riser}V${cy}H${header}V${by}H${b.x}`;
  }

  function mount(root, cfg = {}) {
    const port = new URLSearchParams(location.search).get("port") ?? cfg.port;
    const validPort = /^\d{1,5}$/.test(String(port)) && Number(port) > 0 && Number(port) <= 65535;
    const adminUrl = `http://127.0.0.1:${validPort ? Number(port) : 8080}`;
    const paint = createReadouts();
    root.classList.add("mp");
    const media = matchMedia("(prefers-color-scheme: light)");
    const theme = () => {
      root.dataset.theme =
        cfg.theme === "light" || (cfg.theme !== "dark" && media.matches) ? "light" : "dark";
    };
    theme();
    media.addEventListener("change", theme);

    const title = h("h1", { text: cfg.title || "Live plant" });
    const sub = h("span", { class: "mp-sub mp-num" });
    const pill = h("span", { class: "mp-pill", role: "status" });
    const connectBtn = h("button", {
      class: "mp-btn",
      type: "button",
      "aria-expanded": "false",
      text: "Connection",
    });
    const railBadge = h("span", { class: "mp-badge mp-num", hidden: true });
    const railBtn = h(
      "button",
      {
        class: "mp-btn",
        type: "button",
        "aria-controls": "mp-rail",
        title: "Alarms and equipment details",
      },
      "Details",
      railBadge,
    );
    const field = h("input", {
      type: "password",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: '{"adminUrl": "http://127.0.0.1:8080", "viewToken": "…", "controlToken": "…"}',
    });
    const formError = h("p", { class: "mp-error", role: "alert" });
    const connState = h("p", { class: "mp-hint" });
    const panel = h(
      "section",
      { class: "mp-connect", hidden: true },
      h(
        "form",
        { novalidate: true, onsubmit: submitConnection },
        h(
          "label",
          {},
          "With auth on, paste Connection JSON from 'miravo status --json'. Tokens are remembered in this browser per admin URL. Local --no-auth controls need no setup.",
          field,
        ),
        formError,
        h(
          "div",
          { class: "mp-actions" },
          h("button", { class: "mp-btn", type: "submit", "data-primary": true, text: "Connect" }),
          h("button", {
            class: "mp-btn",
            type: "button",
            text: "Forget tokens",
            onclick: () => store.setConnection({ adminUrl: store.conn.adminUrl }),
          }),
        ),
        connState,
      ),
    );
    const kpis = h("div", { class: "mp-kpis" });
    const svg = s("svg", { class: "mp-schematic", role: "group", "aria-label": "Plant schematic" });
    const plant = s("g", {}, svg);
    const viewport = h(
      "div",
      {
        class: "mp-viewport",
        tabindex: "0",
        "aria-label":
          "Plant map. Drag or arrow keys to pan, scroll or plus and minus to zoom, 0 to fit.",
      },
      svg,
    );
    const empty = h("p", { class: "mp-empty mp-overlay" });
    const legend = h("div", { class: "mp-legend" });
    const zoomBar = h("div", { class: "mp-zoom" });
    const alarms = h("section", { class: "mp-alarms", "aria-label": "Alarms" });
    const inspector = h("section", { class: "mp-inspector", "aria-live": "polite" });
    const rail = h("aside", { class: "mp-rail", id: "mp-rail" }, alarms, inspector);
    root.replaceChildren(
      h(
        "header",
        { class: "mp-bar" },
        h(
          "div",
          { class: "mp-heading" },
          h("span", { class: "mp-logo", role: "img", "aria-label": "Miravo" }),
          title,
        ),
        sub,
        h("span", { class: "mp-spacer" }),
        pill,
        railBtn,
        connectBtn,
      ),
      panel,
      kpis,
      h(
        "main",
        { class: "mp-body" },
        h("div", { class: "mp-canvas" }, viewport, empty, legend),
        rail,
      ),
    );
    const RAIL_KEY = "miravo-view-rail";
    function setRail(open, remember) {
      root.dataset.rail = open ? "open" : "closed";
      railBtn.setAttribute("aria-expanded", String(open));
      rail.inert = !open;
      if (!remember) return;
      try {
        localStorage.setItem(RAIL_KEY, open ? "open" : "closed");
      } catch {}
    }
    let railOpen = false;
    try {
      railOpen = localStorage.getItem(RAIL_KEY) === "open";
    } catch {}
    setRail(railOpen, false);
    railBtn.onclick = () => setRail(root.dataset.rail !== "open", true);
    connectBtn.onclick = () => {
      panel.hidden = !panel.hidden;
      connectBtn.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) field.focus();
    };

    let selected;
    let view;
    let kpiViews = [];
    let shape = "";
    let size = { w: 0, h: 0 };
    let inspectorViews;
    const store = createStore(adminUrl, onChange);
    const f = facts(store, cfg);
    viewport.append(zoomBar);
    const pan = panZoom(viewport, svg, zoomBar);
    new ResizeObserver(() => {
      if (store.snap) build();
    }).observe(viewport);

    function submitConnection(e) {
      e.preventDefault();
      let next;
      try {
        next = JSON.parse(field.value);
        next.adminUrl ??= store.conn.adminUrl;
        if (typeof next.adminUrl !== "string" || !/^https?:\/\//.test(next.adminUrl))
          throw new Error();
      } catch {
        field.setAttribute("aria-invalid", "true");
        formError.textContent = 'Paste JSON with an "adminUrl" like "http://127.0.0.1:8080".';
        return;
      }
      field.removeAttribute("aria-invalid");
      formError.textContent = "";
      field.value = "";
      store.setConnection({
        adminUrl: next.adminUrl,
        viewToken: next.viewToken || undefined,
        controlToken: next.controlToken || undefined,
      });
    }

    function template() {
      const all = store.snap?.templates || [];
      if (cfg.template)
        return all.find((t) => t.templateId === cfg.template || t.templateName === cfg.template);
      if (all.length < 2) return all[0];
      const areas = new Map();
      for (const tpl of all)
        for (const area of tpl.areas) {
          const lines = areas.get(area.name) || new Set();
          for (const line of area.lines) lines.add(line);
          areas.set(area.name, lines);
        }
      return {
        templateId: all.map((t) => t.templateId).join("/"),
        templateName: "Live plant",
        assetIds: all.flatMap((t) => t.assetIds),
        areas: [...areas].map(([name, lines]) => ({ name, lines: [...lines] })),
        pipes: all.flatMap((t) => t.pipes),
        connections: all.flatMap((t) => t.connections),
      };
    }

    function onChange(kind) {
      root.dataset.link = store.link;
      pill.textContent = LINK_TEXT[store.link];
      connState.textContent = `${store.conn.adminUrl} · ${store.conn.viewToken ? "view token set" : "no view token"} · ${store.snap?.controlTokenRequired === false ? "controls ready" : store.conn.controlToken ? "control token set" : "controls locked"}${store.remembered ? "" : " · browser storage unavailable; memory only"}`;
      if (kind === "snapshot") return build();
      if (!store.snap) return showEmpty();
      const lastKnown = store.link === "stale" || store.link === "disconnected";
      sub.textContent = `${lastKnown ? "last known · " : ""}sim ${clock(store.simTime)} · ×${store.snap.state.config.timeMultiplier}`;
      refresh();
      if (kind === "alarms" || kind === "link") renderAlarms();
    }

    function showEmpty() {
      const text =
        store.link === "disconnected"
          ? `Can't reach ${store.conn.adminUrl}. Start the factory, set port in the mount config (or ?port=<admin port>), or open Connection and paste the JSON from 'miravo status --json' (needed when auth is on).`
          : `Connecting to ${store.conn.adminUrl}…`;
      empty.textContent = text;
      empty.hidden = false;
      if (selected) select(undefined);
    }

    function build() {
      const tpl = template();
      title.textContent = cfg.title || tpl?.templateName || "Live plant";
      document.title = title.textContent;
      if (!tpl) {
        empty.textContent = cfg.template
          ? `Template '${cfg.template}' is not loaded. Load it: miravo load -t ${cfg.template}.`
          : "No template loaded. Start the factory with one: miravo start -t <template>.";
        empty.hidden = false;
        plant.replaceChildren();
        delete root.dataset.ready;
        shape = "";
        if (selected) select(undefined);
        return;
      }
      empty.hidden = true;
      root.dataset.ready = "";
      const lay = layout(tpl, store.snap, cfg, viewport.getBoundingClientRect());
      const models = new Map(store.snap.state.assets.map((a) => [a.id, a.model]));
      const next = JSON.stringify([
        tpl.templateId,
        store.canControl(),
        [...lay.nodes.values()].map((n) => ({ ...n, model: models.get(n.id) })),
        lay.pipes.map(({ from, to, medium, kind, line, d }) => ({
          from,
          to,
          medium,
          kind,
          line,
          d,
        })),
      ]);
      if (next === shape) {
        refresh();
        renderAlarms();
        onChange("link");
        return;
      }
      const resized = !shape || lay.width !== size.w || lay.height !== size.h;
      shape = next;
      size = { w: lay.width, h: lay.height };
      plant.replaceChildren();
      view = { nodes: new Map(), flows: [], buffers: [] };
      for (const band of lay.bands) {
        const g = s("g", { class: "mp-area" }, plant);
        if (band.x > 0 || band.y > 0)
          s(
            "line",
            { x1: band.x + PAD / 2, x2: band.x + band.w - PAD / 2, y1: band.y, y2: band.y },
            g,
          );
        s("text", { x: band.x + PAD / 2, y: band.y + 22 }, g).textContent = words(band.name);
      }
      const pipes = s("g", {}, plant);
      const labels = s("g", {}, plant);
      for (const p of lay.pipes) {
        s(
          "path",
          { class: "mp-pipe", d: p.d, "data-medium": p.medium, "data-kind": p.kind },
          pipes,
        );
        view.flows.push({
          link: p,
          path: s("path", { class: "mp-flow", d: p.d, visibility: "hidden" }, pipes),
        });
        if (p.line) {
          const a = lay.nodes.get(p.from);
          const b = lay.nodes.get(p.to);
          const text = s(
            "text",
            {
              class: "mp-buffer",
              x: (a.x + NODE + b.x) / 2,
              y: a.y + NODE / 2 - 10,
              "text-anchor": "middle",
            },
            labels,
          );
          view.buffers.push({ text, line: p.line, after: p.from });
        }
      }
      const layer = s("g", {}, plant);
      for (const n of lay.nodes.values())
        view.nodes.set(n.id, drawNode(layer, n, models.get(n.id) || ""));
      renderLegend(lay.pipes);
      buildKpis();
      renderAlarms();
      if (selected && !view.nodes.has(selected)) selected = undefined;
      select(selected);
      onChange("link");
      if (resized) pan.start();
    }

    function drawNode(parent, n, model) {
      const name = f.label(n.id);
      const g = s(
        "g",
        {
          class: "mp-node",
          "data-id": n.id,
          transform: `translate(${n.x} ${n.y})`,
          tabindex: "0",
          role: "button",
        },
        parent,
      );
      s("rect", { class: "mp-hit", x: -40, y: -28, width: NODE + 80, height: NODE + 72 }, g);
      s("rect", { class: "mp-sel", x: -8, y: -8, width: NODE + 16, height: NODE + 16, rx: 14 }, g);
      s("rect", { class: "mp-ring", x: -4, y: -4, width: NODE + 8, height: NODE + 8, rx: 12 }, g);
      const sym = s("g", { transform: "translate(8 8)" }, g);
      sym.innerHTML = symbolFor(n.id, model, cfg);
      const nameText = s(
        "text",
        { class: "mp-name", x: NODE / 2, y: -12, "text-anchor": "middle" },
        g,
      );
      fitLabel(nameText, name, true);
      s("title", {}, g).textContent = name;
      const value = s(
        "text",
        { class: "mp-value", x: NODE / 2, y: NODE + 20, "text-anchor": "middle" },
        g,
      );
      const state = s(
        "text",
        { class: "mp-state", x: NODE / 2, y: NODE + 36, "text-anchor": "middle" },
        g,
      );
      let level;
      const outline = sym.querySelector(".mp-level");
      if (outline && f.level(n.id) !== undefined) {
        const clipId = `mp-clip-${n.id.replace(/[^\w-]/g, "_")}`;
        s("clipPath", { id: clipId }, sym).append(outline.cloneNode());
        const fill = s("g", { "clip-path": `url(#${clipId})` });
        outline.before(fill);
        const y0 = Number(outline.getAttribute("y"));
        const h0 = Number(outline.getAttribute("height"));
        level = {
          y0,
          h0,
          rect: s("rect", { class: "mp-level-fill", x: 0, width: 48 }, fill),
          top: s("line", { class: "mp-level-top", x1: 0, x2: 48 }, fill),
        };
      }
      const pick = () => select(n.id);
      g.addEventListener("click", pick);
      g.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        pick();
      });
      return { g, name, value, state, level };
    }

    function refresh() {
      if (!view) return;
      for (const [id, v] of view.nodes) {
        const st = f.state(id);
        const r = f.reading(id);
        v.g.dataset.state = st.tone;
        fitLabel(v.state, st.text);
        paint(
          v.value,
          r?.text || "",
          typeof store.member(id, f.detail(id)?.display.headline[0])?.value === "number",
        );
        if (r?.degraded) v.g.dataset.quality = "degraded";
        else delete v.g.dataset.quality;
        v.g.setAttribute("aria-label", [v.name, st.text, r?.text].filter(Boolean).join(", "));
        const pct = v.level && f.level(id);
        if (pct !== undefined && v.level) {
          const y = v.level.y0 + v.level.h0 * (1 - pct / 100);
          v.level.rect.setAttribute("y", y);
          v.level.rect.setAttribute("height", v.level.y0 + v.level.h0 - y);
          v.level.top.setAttribute("y1", y);
          v.level.top.setAttribute("y2", y);
        }
      }
      for (const { link, path } of view.flows) {
        const moving = link.line
          ? store.link === "live" && f.station(link.from)?.state === "running"
          : f.flowing(link);
        path.setAttribute("visibility", moving ? "visible" : "hidden");
      }
      for (const b of view.buffers) {
        const buf = store.snap.state.lines
          .find((l) => l.line === b.line)
          ?.buffers.find((x) => x.after === b.after);
        paint(b.text, buf ? `${buf.level}/${buf.capacity}` : "");
      }
      updateKpis();
      if (selected) updateInspector();
    }

    function renderLegend(pipes) {
      const media = [...new Set(pipes.map((p) => p.medium))];
      const items = [
        ...media.map((m) =>
          h(
            "span",
            { style: `color: var(--mp-${m}, var(--mp-other))` },
            h("i"),
            h("span", { style: "color: var(--mp-muted)", text: m }),
          ),
        ),
        pipes.some((p) => p.kind === "declared")
          ? h("span", {}, h("i", { "data-kind": "declared" }), "declared, not simulated")
          : null,
        h("span", {}, h("i", { class: "mp-legend-flow" }), "moving flow"),
        h("a", {
          class: "mp-credit",
          href: "https://miravo.litmus.io",
          target: "_blank",
          rel: "noreferrer",
          text: "Powered by Miravo",
        }),
      ];
      legend.replaceChildren(...items.filter(Boolean));
    }

    function defaultKpis() {
      const list = [{ kind: "running" }, { kind: "faults" }];
      const ids = template()?.assetIds || [];
      const lines = store.snap.state.lines.filter((l) =>
        l.stations.some((x) => ids.includes(x.id)),
      );
      for (const line of lines.slice(0, 2))
        list.push(
          {
            kind: "line",
            line: line.line,
            metric: "good",
            label: `${words(line.line.split("/").at(-1))} good`,
          },
          {
            kind: "line",
            line: line.line,
            metric: "scrap",
            label: `${words(line.line.split("/").at(-1))} scrap`,
          },
        );
      return list;
    }
    function buildKpis() {
      kpiViews = (cfg.kpis || defaultKpis()).map((spec) => {
        const value = h("div", { class: "mp-kpi-value" });
        const spark =
          spec.kind === "member" && spec.trend !== false
            ? s("svg", {
                class: "mp-spark",
                viewBox: "0 0 100 30",
                preserveAspectRatio: "none",
                "aria-hidden": "true",
              })
            : null;
        const label =
          spec.label || { running: "Running", faults: "Active faults" }[spec.kind] || "";
        const box = h(
          "div",
          { class: "mp-kpi" },
          h("div", { class: "mp-kpi-label", text: label, title: label }),
          value,
          spark,
        );
        return { spec, box, value, spark };
      });
      kpis.replaceChildren(...kpiViews.map((k) => k.box));
      updateKpis();
    }
    function updateKpis() {
      const ids = template()?.assetIds || [];
      for (const k of kpiViews) {
        const { spec } = k;
        let text = "–";
        let unit = "";
        let tone;
        if (spec.kind === "running") {
          const tones = ids.map((id) => f.state(id).tone).filter((t) => t !== "unknown");
          text = `${tones.filter((t) => t === "running").length}`;
          unit = `/ ${tones.length}`;
        } else if (spec.kind === "faults") {
          const n = store.alarms.filter((a) => a.active && ids.includes(a.asset)).length;
          text = String(n);
          tone = n ? "bad" : undefined;
        } else if (spec.kind === "line") {
          const stations = store.snap.state.lines.find((l) => l.line === spec.line)?.stations || [];
          const n =
            spec.metric === "scrap"
              ? stations.reduce((sum, x) => sum + x.scrap, 0)
              : stations.at(-1)?.good;
          if (n !== undefined) text = fmt(n);
        } else if (spec.kind === "member") {
          const m = store.member(spec.asset, spec.member);
          if (m) {
            text = num(m.value, m.unit);
            unit = (UNITS[m.unit] ?? m.unit) || "";
          }
          if (k.spark) sparkline(k.spark, store.history(spec.asset, spec.member));
        }
        paint(
          k.value,
          `${text}\u0000${unit}`,
          spec.kind !== "member" ||
            typeof store.member(spec.asset, spec.member)?.value === "number",
          () => k.value.replaceChildren(text, unit ? h("small", { text: unit }) : ""),
        );
        if (tone) k.box.dataset.tone = tone;
        else delete k.box.dataset.tone;
        k.box.toggleAttribute("data-stale", store.link !== "live");
      }
    }

    const clearErrors = new Map();
    const alarmKey = (a) => `${a.asset}\u0000${a.fault}`;
    function clearButton(a) {
      const btn = h("button", {
        class: "mp-btn mp-clear",
        type: "button",
        text: "Clear",
        disabled: !store.canControl(),
        "aria-label": `Clear ${words(a.fault)} on ${f.label(a.asset)}`,
      });
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = "Clearing…";
        const out = await store.command({ type: "clearFault", assetId: a.asset, fault: a.fault });
        if (out.ok) clearErrors.delete(alarmKey(a));
        else clearErrors.set(alarmKey(a), out.message);
        renderAlarms();
      };
      return btn;
    }

    function renderAlarms() {
      const ids = new Set(template()?.assetIds || []);
      const list = store.alarms.filter((a) => ids.has(a.asset));
      const active = list.filter((a) => a.active).length;
      railBadge.hidden = active === 0;
      railBadge.textContent = String(active);
      alarms.replaceChildren(
        h("h2", {
          text: `Alarms${list.some((a) => a.active) ? ` · ${list.filter((a) => a.active).length} active` : ""}`,
        }),
        list.length
          ? h(
              "ol",
              {},
              ...list.slice(0, 12).map((a) =>
                h(
                  "li",
                  { class: "mp-alarm", "data-active": String(a.active) },
                  h("button", {
                    type: "button",
                    onclick: () => select(a.asset),
                    text: `${f.label(a.asset)} · ${words(a.fault)}${a.active ? "" : " (cleared)"}`,
                  }),
                  h("time", { text: clock(a.since) }),
                  a.active ? clearButton(a) : null,
                  clearErrors.has(alarmKey(a))
                    ? h("p", {
                        class: "mp-result",
                        "data-tone": "bad",
                        text: clearErrors.get(alarmKey(a)),
                      })
                    : null,
                ),
              ),
            )
          : h("p", { class: "mp-empty", text: "No faults since the page opened." }),
      );
    }

    function select(id) {
      if (id && id !== selected) setRail(true, false);
      selected = id;
      for (const [nodeId, v] of view?.nodes || [])
        v.g.setAttribute("aria-selected", String(nodeId === id));
      buildInspector();
    }

    function inspectorSpec(id) {
      const model = f.asset(id)?.model;
      return cfg.inspector?.[id] || cfg.inspector?.[model] || {};
    }

    function buildInspector() {
      const d = selected && f.detail(selected);
      if (!d) {
        inspectorViews = undefined;
        inspector.replaceChildren(
          h("h2", { text: "Equipment" }),
          h("p", {
            class: "mp-empty",
            text: "Select equipment on the plant for its live values, trends and controls.",
          }),
        );
        return;
      }
      const spec = inspectorSpec(d.id);
      const variables = d.members.filter((m) => m.kind !== "property");
      const first = spec.members || d.display.headline;
      const shown = [
        ...first.filter((n) => variables.some((m) => m.name === n)),
        ...variables.map((m) => m.name).filter((n) => !first.includes(n)),
      ];
      const trendNames = (spec.trends || d.display.headline)
        .filter((n) => typeof store.member(d.id, n)?.value === "number")
        .slice(0, 3);
      const status = h("div", { class: "mp-status" });
      const values = h("dl");
      const rows = shown
        .filter((name) => !trendNames.includes(name))
        .map((name) => {
          const dd = h("dd");
          values.append(h("dt", { text: words(name) }), dd);
          return { name, dd };
        });
      const trends = trendNames.map((name) => {
        const now = h("span", { class: "mp-num" });
        const span = h("div", { class: "mp-trend-range mp-num" });
        const svgEl = s("svg", {
          viewBox: "0 0 100 30",
          preserveAspectRatio: "none",
          "aria-hidden": "true",
        });
        return {
          name,
          now,
          span,
          svg: svgEl,
          box: h(
            "div",
            { class: "mp-trend" },
            h("div", { class: "mp-trend-head" }, h("span", { text: words(name) }), now),
            svgEl,
            span,
          ),
        };
      });
      inspector.replaceChildren(
        h("h2", { text: "Equipment" }),
        h(
          "div",
          { class: "mp-title" },
          h("strong", { text: f.label(d.id) }),
          h("span", { class: "mp-id", text: d.id }),
          h("span", { class: "mp-id", text: f.asset(d.id)?.model || "" }),
        ),
        status,
        ...trends.map((t) => t.box),
        values,
        controls(d, spec),
      );
      inspectorViews = { status, rows, trends };
      updateInspector();
    }

    function updateInspector() {
      if (!inspectorViews || !selected) return;
      const st = f.state(selected);
      inspectorViews.status.textContent = st.text || "No state reported";
      inspectorViews.status.dataset.tone =
        { running: "ok", waiting: "warn", fault: "bad", quarantined: "bad" }[st.tone] || "";
      for (const r of inspectorViews.rows) {
        const m = store.member(selected, r.name);
        paint(r.dd, m ? fmt(m.value, m.unit) : "–", typeof m?.value === "number");
        r.dd.dataset.quality = m && m.quality !== "good" ? "degraded" : "good";
      }
      for (const t of inspectorViews.trends) {
        const m = store.member(selected, t.name);
        paint(t.now, m ? fmt(m.value, m.unit) : "–", typeof m?.value === "number");
        const samples = store.history(selected, t.name);
        sparkline(t.svg, samples);
        const vs = samples.map((x) => x.v);
        paint(
          t.span,
          vs.length > 1
            ? `${num(Math.min(...vs), m?.unit)} – ${num(Math.max(...vs), m?.unit)} since opened`
            : "Recording since opened",
        );
      }
    }

    function controls(d, spec) {
      const wanted = (name) => !spec.controls || spec.controls.includes(name);
      const box = h("div", { class: "mp-controls" }, h("h2", { text: "Controls" }));
      const add = (name, hint, inputs, send) => {
        const result = h("p", { class: "mp-result", role: "status" });
        const run = async (body) => {
          result.textContent = "Sending…";
          delete result.dataset.tone;
          const out = await store.command({ assetId: d.id, ...body });
          result.textContent = out.message;
          result.dataset.tone = out.ok ? "ok" : "bad";
        };
        box.append(
          h(
            "div",
            { class: "mp-control" },
            h(
              "div",
              { class: "mp-control-head" },
              h("span", { text: words(name) }),
              h("span", { text: hint }),
            ),
            h("div", { class: "mp-control-row" }, ...inputs, ...send(run)),
            result,
          ),
        );
      };
      const valueInput = (type, current, options, range) =>
        options
          ? h(
              "select",
              { "aria-label": "Value" },
              ...options.map((o) =>
                h("option", { value: o, text: o, selected: String(o) === String(current) }),
              ),
            )
          : type === "Boolean" || type === "boolean"
            ? h(
                "select",
                { "aria-label": "Value" },
                h("option", { value: "true", text: "on", selected: current === true }),
                h("option", { value: "false", text: "off", selected: current === false }),
              )
            : h("input", {
                "aria-label": "Value",
                value: current ?? "",
                inputmode: "decimal",
                min: range?.[0],
                max: range?.[1],
              });
      const parse = (el, type) => {
        const raw = el.value;
        if (el.tagName === "SELECT" && (raw === "true" || raw === "false")) return raw === "true";
        if (/^(String|string)$/.test(type) || el.tagName === "SELECT") return raw;
        return raw.trim() === "" ? Number.NaN : Number(raw);
      };
      const button = (text, onclick, primary) =>
        h("button", {
          class: "mp-btn",
          type: "button",
          text,
          onclick,
          disabled: !store.canControl(),
          "data-primary": primary,
        });

      for (const m of d.controls.members.filter((m) => wanted(m.name))) {
        const current = store.member(d.id, m.name)?.value;
        const input = valueInput(m.dataType, editable(current, m.unit), m.enum);
        add(m.name, [m.range?.join("–"), m.unit].filter(Boolean).join(" "), [input], (run) => [
          button(
            "Set",
            () => run({ type: "setMember", member: m.name, value: parse(input, m.dataType) }),
            true,
          ),
        ]);
      }
      for (const [name, p] of Object.entries(d.parameters).filter(
        ([n, p]) => p.settable && wanted(n),
      )) {
        const input = valueInput(p.type, editable(p.value, p.unit), undefined, [p.min, p.max]);
        add(
          name,
          [p.min != null && p.max != null ? `${p.min}–${p.max}` : "", p.unit]
            .filter(Boolean)
            .join(" "),
          [input],
          (run) => [
            button(
              "Set",
              () => run({ type: "setParameter", parameter: name, value: parse(input, p.type) }),
              true,
            ),
          ],
        );
      }
      for (const m of d.controls.methods.filter((m) => wanted(m.name))) {
        const args = Object.entries(m.arguments).map(([name, a]) => ({
          name,
          type: a.data_type,
          input: valueInput(a.data_type, "", a.enum_values),
        }));
        for (const a of args) {
          a.input.setAttribute("aria-label", words(a.name));
          a.input.setAttribute("placeholder", words(a.name));
        }
        add(
          m.name,
          "method",
          args.map((a) => a.input),
          (run) => [
            button(
              "Run",
              () =>
                run({
                  type: "invokeMethod",
                  method: m.name,
                  arguments: Object.fromEntries(args.map((a) => [a.name, parse(a.input, a.type)])),
                }),
              true,
            ),
          ],
        );
      }
      for (const fault of d.controls.faults.filter((x) => wanted(x.name))) {
        add(fault.name, "fault", [], (run) => [
          button("Trigger", () => run({ type: "triggerFault", fault: fault.name })),
          button("Clear", () => run({ type: "clearFault", fault: fault.name })),
        ]);
      }
      if (box.children.length === 1)
        box.append(h("p", { class: "mp-empty", text: "No controls declared for this equipment." }));
      else if (!store.canControl())
        box.insertBefore(
          h("p", { class: "mp-empty", text: "Paste Connection JSON to unlock controls" }),
          box.children[1],
        );
      return box;
    }

    store.connect();
    showEmpty();
    return { select: (id) => select(id) };
  }

  function panZoom(viewport, svg, bar) {
    let full = { x: 0, y: 0, w: 1, h: 1 };
    let vb = { ...full };
    const apply = () => svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    const rect = () => viewport.getBoundingClientRect();
    const scale = () => Math.max(vb.w / rect().width, vb.h / rect().height);
    function toPlant(cx, cy) {
      const r = rect();
      const k = scale();
      return {
        x: vb.x + (cx - r.left - (r.width - vb.w / k) / 2) * k,
        y: vb.y + (cy - r.top - (r.height - vb.h / k) / 2) * k,
      };
    }
    function zoom(factor, cx, cy) {
      const r = rect();
      const w = Math.min(
        2 * Math.max(full.w, r.width, (full.h * r.width) / r.height),
        Math.max(full.w / 6, vb.w / factor),
      );
      const fz = vb.w / w;
      const p = toPlant(cx ?? r.left + r.width / 2, cy ?? r.top + r.height / 2);
      vb = { x: p.x - (p.x - vb.x) / fz, y: p.y - (p.y - vb.y) / fz, w: vb.w / fz, h: vb.h / fz };
      apply();
    }
    function panBy(dx, dy) {
      const k = scale();
      vb.x -= dx * k;
      vb.y -= dy * k;
      apply();
    }
    const fit = () => {
      const r = rect();
      if (!r.width || !r.height || !svg.firstElementChild?.childElementCount) return;
      const bounds = svg.firstElementChild.getBBox();
      full = { x: bounds.x - 24, y: bounds.y - 24, w: bounds.width + 48, h: bounds.height + 48 };
      const k = Math.max(full.w / r.width, full.h / r.height, 1 / 1.75);
      const w = r.width * k;
      const h = r.height * k;
      vb = { x: full.x + (full.w - w) / 2, y: full.y + (full.h - h) / 2, w, h };
      apply();
    };
    new ResizeObserver(fit).observe(viewport);
    const btn = (text, label, onclick) =>
      h("button", { class: "mp-btn", type: "button", "aria-label": label, text, onclick });
    bar.replaceChildren(
      btn("−", "Zoom out", () => zoom(1 / 1.25)),
      btn("+", "Zoom in", () => zoom(1.25)),
      btn("Fit", "Fit plant", fit),
    );

    viewport.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        zoom(Math.exp(-e.deltaY * 0.0022), e.clientX, e.clientY);
      },
      { passive: false },
    );
    const points = new Map();
    let moved = false;
    viewport.addEventListener("pointerdown", (e) => {
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
    });
    viewport.addEventListener("pointermove", (e) => {
      const last = points.get(e.pointerId);
      if (!last) return;
      if (points.size === 1) {
        if (!moved && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 4) return;
        if (!moved) viewport.setPointerCapture(e.pointerId);
        moved = true;
        viewport.dataset.dragging = "";
        panBy(e.clientX - last.x, e.clientY - last.y);
      } else {
        moved = true;
        const [a, b] = [...points.values()];
        const before = Math.hypot(a.x - b.x, a.y - b.y);
        points.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [c, d] = [...points.values()];
        zoom(Math.hypot(c.x - d.x, c.y - d.y) / (before || 1), (c.x + d.x) / 2, (c.y + d.y) / 2);
        return;
      }
      points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    });
    const up = (e) => {
      points.delete(e.pointerId);
      delete viewport.dataset.dragging;
    };
    viewport.addEventListener("pointerup", up);
    viewport.addEventListener("pointercancel", up);
    viewport.addEventListener(
      "click",
      (e) => {
        if (!moved) return;
        e.stopPropagation();
        moved = false;
      },
      true,
    );
    viewport.addEventListener("keydown", (e) => {
      if (e.target !== viewport) return;
      const step = {
        ArrowLeft: [40, 0],
        ArrowRight: [-40, 0],
        ArrowUp: [0, 40],
        ArrowDown: [0, -40],
      }[e.key];
      if (step) panBy(...step);
      else if (e.key === "+" || e.key === "=") zoom(1.25);
      else if (e.key === "-") zoom(1 / 1.25);
      else if (e.key === "0") fit();
      else return;
      e.preventDefault();
    });
    return {
      start: fit,
    };
  }

  globalThis.MiravoPlant = { mount, symbols: Object.keys(SYMBOLS) };
})();
