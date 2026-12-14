export const datasource = { type: "grafana-postgresql-datasource", uid: "plant-events" };

export const pages = {
  floor: ["01-plant-overview", "acme-overview", "Plant Overview", "Floor"],
  production: ["02-line-oee", "acme-line", "Line-1 OEE & Downtime", "Production"],
  maintenance: [
    "03-condition-predictive",
    "acme-condition",
    "Asset Condition & Predictive",
    "Maintenance",
  ],
  energy: ["04-energy-utilities", "acme-energy", "Energy & Utilities", "Energy"],
  quality: ["05-quality-genealogy", "acme-quality", "Quality & Genealogy", "Quality"],
  incidents: ["06-incident-evidence", "acme-incidents", "Incident Evidence", "Incidents"],
  executive: ["07-shift-comparison", "acme-executive", "Shift Comparison", "Executive"],
  routes: ["08-edge-operations", "acme-edge", "Edge Operations", "Edge operations"],
} as const;

export type Page = keyof typeof pages;

export const equipment = [
  ["cnc-op10", "DET-L01-OP10", "Rough machining center"],
  ["cnc-op20", "DET-L01-OP20", "Finish machining center"],
  ["robot-transfer", "DET-L01-RB01", "Transfer robot"],
  ["press-op40", "DET-L01-OP40", "Assembly press"],
  ["conveyor-inspect", "DET-L01-CV01", "Inspection conveyor"],
  ["robot-pack", "DET-L01-RB02", "Packing robot"],
  ["compressor-001", "DET-UTL-AC01", "Shop air compressor"],
  ["chiller-001", "DET-UTL-CH01", "Process chiller"],
  ["pump-coolant", "DET-UTL-P01", "Coolant pump"],
  ["vfd-001", "DET-UTL-VFD01", "Coolant pump drive"],
  ["genset-001", "DET-UTL-G01", "Standby generator"],
] as const;

export const shifts = ["All", "Day", "Afternoon", "Night"] as const;
export const defaults = { run: "@latest", shift: "All", asset: "*", serial: "" };
export type Bindings = typeof defaults;
export type Variable = keyof Bindings;

export function sqlString(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

export const resolvedRunVariable = "resolved_run";

export function bind(name: Variable | typeof resolvedRunVariable) {
  return `\${${name}:sqlstring}`;
}

export function resolveRun(pick: string, to: string) {
  return `coalesce((SELECT run_id FROM public.ops_runs WHERE started_at < least(${to}, now())
    AND (${pick} = ${sqlString(defaults.run)} OR run_id = ${pick}) ORDER BY started_at DESC LIMIT 1), '@none')`;
}

export const resolvedRunQuery = `SELECT ${resolveRun(bind("run"), "$__timeTo()::timestamptz")} AS __value`;

export function viewLink(
  page: Page,
  select: Partial<Bindings> = {},
  range: "snapshot" | "dashboard" = "snapshot",
) {
  const [_, uid, title, label] = pages[page];
  const slug = title.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
  const query = Object.keys(defaults).map((key) => {
    const variable = key as Variable;
    const chosen =
      variable === "serial" && select.run !== undefined ? defaults.serial : select[variable];
    const source = variable === "run" ? resolvedRunVariable : variable;
    return `var-${key}=${chosen ?? `\${${source}:percentencode}`}`;
  });
  if (range === "snapshot") query.unshift(`from=\${__from}`, `to=\${__to}`);
  return {
    title: label,
    url: `/d/${uid}/${slug}?${query.join("&")}`,
  };
}

export const cellValue = `\${__value.raw:percentencode}`;
export const assetCell = `\${__data.fields["Asset ID"]:percentencode}`;

export const color = {
  good: "#57E6BB",
  warn: "#FFBB57",
  bad: "#FF7069",
  unknown: "#B2BECB",
  measure: "#58C9FF",
  plan: "#CCD5DF",
  compare: "#889FFF",
  accent: "#D4E989",
};

export const units = {
  parts: "suffix: pcs",
  percent: "percentunit",
  seconds: "dtdurations",
  instant: "dateTimeAsIso",
  timestamp: "time:YYYY-MM-DD HH:mm:ss",
  kw: "kwatt",
  kwh: "kwatth",
  energyPerGood: "suffix: kWh/pc",
  usd: "currencyUSD",
  usdPerGood: "suffix: USD/pc",
  mm: "lengthmm",
  vibration: "suffix: mm/s",
  bar: "suffix: bar",
  temp: "celsius",
  amps: "amp",
  flow: "suffix: cfm",
};

export const states = {
  running: ["Running", color.good],
  fresh: ["Recent", color.good],
  recent: ["Recent", color.good],
  stale: ["Stale", color.warn],
  warming: ["Warming up", color.warn],
  "warming up": ["Warming up", color.warn],
  partial: ["Partial", color.warn],
  bad: ["Bad quality", color.bad],
  missing: ["Missing", color.unknown],
  "No run in range": ["No run in range", color.unknown],
  unknown: ["Unknown", color.unknown],
  down_unplanned: ["Unplanned stop", color.bad],
  down_planned: ["Planned stop", color.measure],
  starved: ["Starved", color.warn],
  blocked: ["Blocked", color.warn],
  idle: ["Idle", color.unknown],
  open: ["Open", color.warn],
  closed: ["Closed", color.good],
  proposed: ["Proposed", color.warn],
  complete: ["Complete", color.good],
  observed: ["Observed", color.good],
  receipt_seen: ["Part seen", color.good],
  estimated_power: ["Current-based estimate", color.warn],
  "awaiting order": ["Awaiting order", color.warn],
  "planned break": ["Planned break", color.measure],
  "above ideal rate": ["Above ideal rate", color.warn],
  availability_gap: ["Avail. gap", color.warn],
  performance_gap: ["Perf. gap", color.warn],
  quality_gap: ["Quality gap", color.warn],
  incomplete: ["Incomplete", color.warn],
  interrupted: ["Interrupted", color.warn],
  gap: ["Evidence gap", color.warn],
  unresolved: ["Unresolved", color.warn],
  good: ["Good", color.good],
  shipped: ["Shipped", color.good],
  scrap: ["Scrap", color.bad],
  recheck: ["Recheck", color.warn],
  reject: ["Reject", color.bad],
  accept: ["Accept", color.good],
  "No matching shift": ["No matching shift", color.unknown],
  "No match": ["No match", color.unknown],
} as const;

export function runOptions() {
  return `SELECT label AS __text, id AS __value FROM (
  SELECT 'Latest run at range end' AS label, ${sqlString(defaults.run)} AS id, NULL::timestamptz AS started_at
  UNION ALL
  (SELECT left(run_id, 8) || ' · ' || to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || ' UTC',
          run_id, started_at FROM public.ops_runs WHERE run_id IS NOT NULL ORDER BY started_at DESC LIMIT 200)
) AS runs ORDER BY started_at DESC NULLS FIRST`;
}

export function variables(page: Page) {
  const option = (text: string, value: string, selected = false) => ({ text, value, selected });
  const currentRun = option("Latest run at range end", defaults.run, true);
  const currentShift = option("All", defaults.shift, true);
  const currentAsset = option("All equipment", defaults.asset, true);
  return [
    {
      name: "run",
      label: "Run",
      type: "query",
      datasource,
      definition: runOptions(),
      query: runOptions(),
      refresh: 1,
      options: [],
      current: currentRun,
      skipUrlSync: false,
    },
    {
      name: resolvedRunVariable,
      type: "query",
      datasource,
      definition: resolvedRunQuery,
      query: resolvedRunQuery,
      refresh: 2,
      hide: 2,
      options: [],
      current: option("No matching run", "@none", true),
      skipUrlSync: true,
    },
    {
      name: "shift",
      label: "Detroit shift",
      type: "custom",
      query: shifts.join(","),
      options: shifts.map((shift) => option(shift, shift, shift === defaults.shift)),
      current: currentShift,
      skipUrlSync: false,
    },
    {
      name: "asset",
      label: "Equipment",
      type: "custom",
      query: [
        "All equipment : *",
        ...equipment.map(([id, tag, name]) => `${tag} · ${name} : ${id}`),
      ].join(","),
      options: [
        currentAsset,
        ...equipment.map(([id, tag, name]) => option(`${tag} · ${name}`, id)),
      ],
      current: currentAsset,
      skipUrlSync: false,
    },
    {
      name: "serial",
      label: "Exact serial",
      hide: page === "quality" ? 0 : 2,
      type: "textbox",
      query: defaults.serial,
      current: option("", defaults.serial, true),
      skipUrlSync: false,
    },
  ];
}
