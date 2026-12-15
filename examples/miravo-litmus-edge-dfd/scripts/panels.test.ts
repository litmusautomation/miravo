import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface Check {
  version: number;
  from: string;
  to: string;
  bindings: Record<string, string | null>;
  queries: { refId: string; datasource: { uid: string }; rawSql: string; format: string }[];
  artifacts: {
    file: string;
    uid: string;
    sha256: string;
    panels: { title: string; refs: string[] }[];
  }[];
  variables: { resolvedRun: { rawSql: string } };
}

interface Dashboard {
  uid: string;
  tags: string[];
  links: { type: string; url: string; includeVars: boolean; keepTime: boolean }[];
  panels: {
    type: string;
    title?: string;
    options?: { content?: string; reduceOptions?: { fields: string } };
    links?: { url: string }[];
    targets?: { datasource: { uid: string }; rawSql: string }[];
    transformations?: { id: string; options: Record<string, unknown> }[];
    fieldConfig?: {
      defaults: { custom?: { spanNulls?: boolean | number } };
      overrides: { matcher: { options: string }; properties: { id: string; value: unknown }[] }[];
    };
  }[];
}

const scripts = import.meta.dir;
const checkedIn = join(scripts, "../grafana/dashboards");
const run = (path: string, ...args: string[]) => Bun.spawnSync([process.execPath, path, ...args]);
const runCheckedIn = (...args: string[]) => run(join(scripts, "panels.ts"), ...args);

function result(process: ReturnType<typeof run>): Check {
  if (process.exitCode !== 0) throw new Error(process.stderr.toString());
  return JSON.parse(process.stdout.toString());
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "detroit-panels-"));
  try {
    const script = join(root, "scripts/panels.ts");
    await cp(join(scripts, "panels.ts"), script);
    await cp(join(scripts, "views"), join(root, "scripts/views"), { recursive: true });
    return {
      output: join(root, "grafana/dashboards"),
      run: (...args: string[]) => run(script, ...args),
      [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

function panelLinks(panel: Dashboard["panels"][number]) {
  const urls = (panel.links ?? []).map(({ url }) => url);
  for (const { properties } of panel.fieldConfig?.overrides ?? []) {
    for (const { id, value } of properties) {
      if (id === "links" && Array.isArray(value)) urls.push(...value.map((link) => link.url));
    }
  }
  return urls;
}

function panelSql(check: Check, uid: string, title: string) {
  const ref = check.artifacts
    .find((artifact) => artifact.uid === uid)
    ?.panels.find((panel) => panel.title === title)?.refs[0];
  const query = check.queries.find(({ refId }) => refId === ref);
  if (!query) throw new Error(`Missing ${uid} / ${title} query.`);
  return query.rawSql;
}

const uids = new Set([
  "acme-overview",
  "acme-line",
  "acme-condition",
  "acme-energy",
  "acme-quality",
  "acme-incidents",
  "acme-executive",
  "acme-edge",
]);

test("the eight views share one datasource and preserve filter context in navigation", async () => {
  const check = result(runCheckedIn("--check"));
  expect(new Set(check.artifacts.map(({ uid }) => uid))).toEqual(uids);
  expect(check.artifacts).toHaveLength(uids.size);
  const linked = new Set<string>();
  const drills = new Set<string>();
  for (const artifact of check.artifacts) {
    const provisioned = Bun.file(join(checkedIn, artifact.file));
    expect(Bun.SHA256.hash(await provisioned.text(), "hex")).toBe(artifact.sha256);
    const dashboard: Dashboard = await provisioned.json();
    expect(dashboard.uid).toBe(artifact.uid);
    expect(dashboard.panels[0]?.options?.content).toContain(`\${resolved_run:text}`);
    const menu = new Set<string>();
    for (const item of dashboard.links) {
      expect(item).toMatchObject({ type: "link", includeVars: false, keepTime: true });
      const url = new URL(item.url, "https://grafana.example.invalid");
      menu.add(url.pathname.split("/")[2] ?? "");
      expect(url.searchParams.getAll("var-run")).toEqual([`\${resolved_run:percentencode}`]);
      expect(url.searchParams.has("from")).toBe(false);
      expect(url.searchParams.has("to")).toBe(false);
      for (const key of ["shift", "asset", "serial"]) {
        expect(url.searchParams.get(`var-${key}`)).toBe(`\${${key}:percentencode}`);
      }
    }
    expect(menu).toEqual(new Set([...uids].filter((uid) => uid !== dashboard.uid)));
    expect(dashboard.tags).toContain("detroit-simulation");
    expect(dashboard.panels.filter(({ targets }) => targets?.length).length).toBeGreaterThan(0);
    for (const panel of dashboard.panels) {
      if (panel.type === "timeseries" || panel.type === "state-timeline") {
        const line =
          panel.type === "timeseries" && !["acme-quality", "acme-edge"].includes(dashboard.uid);
        expect(panel.fieldConfig?.defaults.custom?.spanNulls).toBe(line ? 3_600_000 : false);
      }
      for (const target of panel.targets ?? []) expect(target.datasource.uid).toBe("plant-events");
      for (const url of panelLinks(panel)) {
        const link = new URL(url, "https://grafana.example.invalid");
        const uid = link.pathname.split("/")[2] ?? "";
        expect(uids.has(uid)).toBe(true);
        linked.add(uid);
        expect(link.searchParams.get("from")).toBe(`\${__from}`);
        expect(link.searchParams.get("to")).toBe(`\${__to}`);
        const context = ["run", "shift", "asset", "serial"];
        for (const key of context) {
          const value = link.searchParams.get(`var-${key}`);
          if (
            key === "serial" &&
            link.searchParams.get("var-run") === `\${__value.raw:percentencode}`
          ) {
            expect(value).toBe("");
            continue;
          }
          expect(value).toMatch(/^(\*|[a-z0-9-]+|\$\{[^}]+:percentencode\})$/);
          if (value === `\${__value.raw:percentencode}`) drills.add(key);
          else if (key === "run") expect(value).toBe(`\${resolved_run:percentencode}`);
          else if (key === "serial") expect(value).toBe(`\${serial:percentencode}`);
        }
      }
    }
  }
  expect(linked).toEqual(uids);
  expect(drills).toEqual(new Set(["run", "asset", "serial"]));
});

test("check exposes executable Grafana requests for both resolved and latest-run selections", () => {
  const check = result(
    runCheckedIn(
      "--check",
      "--run",
      "owner's run",
      "--resolved-run",
      "owner's run",
      "--shift",
      "Night",
      "--asset",
      "pump-coolant",
      "--serial",
      "part's:12 & 7",
      "--from",
      "1764673200000",
      "--to",
      "1764676800000",
    ),
  );
  expect(check).toMatchObject({ version: 1, from: "1764673200000", to: "1764676800000" });
  expect(check.bindings).toEqual({
    run: "owner's run",
    resolved_run: "owner's run",
    shift: "Night",
    asset: "pump-coolant",
    serial: "part's:12 & 7",
  });
  const refs = check.artifacts.flatMap(({ panels }) => panels.flatMap(({ refs }) => refs));
  expect(check.queries.map(({ refId }) => refId)).toEqual(refs);
  expect(new Set(refs).size).toBe(refs.length);
  for (const query of check.queries) {
    expect(query.datasource.uid).toBe("plant-events");
    expect(query.rawSql).not.toMatch(/\$\{[^}]+\}/);
    expect(query.rawSql).toContain("'owner''s run' AS resolved");
    expect(query.rawSql).toContain("'Night' AS shift");
    expect(query.rawSql).toContain("'pump-coolant' AS asset");
    expect(query.rawSql).toContain("'part''s:12 & 7' AS serial");
    expect(query.rawSql).toContain("$__timeFrom()");
    expect(query.rawSql).toContain("$__timeTo()");
  }
  expect(check.variables.resolvedRun.rawSql).toContain("'owner''s run'");
  const latest = result(runCheckedIn("--check"));
  expect(latest.bindings).toMatchObject({ run: "@latest", resolved_run: null });
  expect(latest.queries[0]?.rawSql).toContain(
    latest.variables.resolvedRun.rawSql.slice("SELECT ".length, -" AS __value".length),
  );
});

test("queries keep the linked snapshot during a restart or selection change until the new run resolves", () => {
  const check = result(runCheckedIn("--check", "--resolved-run", "A"));
  using db = new Database(":memory:");
  db.exec(`ATTACH ':memory:' AS public;
    CREATE TABLE public.ops_runs(run_id,started_at,ended_at);
    INSERT INTO public.ops_runs VALUES ('A',1,3),('B',3,NULL);`);
  function selection(uid: string, title: string) {
    const sql = panelSql(check, uid, title);
    const context = sql.slice(sql.indexOf("FROM input i JOIN public.ops_runs")).split("\n),")[0];
    return db.query(`WITH input(pick,resolved,from_at,to_at) AS (VALUES (?1,?3,?2,4))
      SELECT r.run_id ${context}`);
  }
  const pick = selection("acme-overview", "Runs in range");
  expect(pick.values("@latest", 1, "A")).toEqual([["A"]]);
  expect(pick.values("B", 1, "A")).toEqual([["A"]]);
  for (const run of ["A", "B"]) {
    const resolve = result(runCheckedIn("--check", "--run", run)).variables.resolvedRun.rawSql;
    const snapshot = db
      .query(
        resolve
          .replace("$__timeTo()::timestamptz", "4")
          .replace("now()", "5")
          .replace("least(", "min("),
      )
      .values()[0]?.[0];
    expect(snapshot).toBe(run);
    expect(pick.values(run, 1, String(snapshot))).toEqual([[run]]);
  }
  expect(pick.values("A", 3, "A")).toEqual([]);
  for (const title of ["Later audits / original gauge", "Proposed containment / lot review"]) {
    expect(selection("acme-quality", title).values("A", 3, "A")).toEqual([["A"]]);
  }
});

test("floor and incident drill-downs recognize affected IDs with or without Edge descriptions", () => {
  const check = result(runCheckedIn("--check"));
  const cases = [
    ["press-op40, robot-transfer", ["press-op40", "robot-transfer"]],
    [
      " press-op40 (air_pressure_loss); robot-transfer (gripper_misgrip)",
      ["press-op40", "robot-transfer"],
    ],
    ["press-op40 (air loss, valve closed), robot-transfer", ["press-op40", "robot-transfer"]],
    ["press-op400 (air_pressure_loss)", ["press-op400"]],
  ] as const;
  for (const uid of ["acme-overview", "acme-incidents"]) {
    const sql = check.queries.find(
      ({ refId, rawSql }) =>
        refId.startsWith(`${uid}-`) && rawSql.includes("public.ops_incidents("),
    )?.rawSql;
    if (!sql) throw new Error(`${uid} is missing its incident query.`);
    const pattern = /regexp_matches\(i\.affected_assets, '([^']+)', 'g'\)/.exec(sql)?.[1];
    if (!pattern) throw new Error(`${uid} must normalize both descriptions and bare station IDs.`);
    for (const [source, expected] of cases) {
      expect(Array.from(source.matchAll(new RegExp(pattern, "g")), (match) => match[1])).toEqual([
        ...expected,
      ]);
    }
    expect(sql).toMatch(/s\.asset\s*=\s*ANY\(i\.affected_ids\)/);
    if (uid === "acme-incidents") expect(sql).toMatch(/a\.asset\s*=\s*ANY\(i\.affected_ids\)/);
  }
});

test("floor stations have distinct short codes and keep their asset-specific route links", async () => {
  const dashboard: Dashboard = await Bun.file(join(checkedIn, "01-plant-overview.json")).json();
  const panel = dashboard.panels.find(({ title }) => title === "Line 01 / station evidence");
  const sql = panel?.targets?.[0]?.rawSql ?? "";
  const station = /SELECT ([^\n]+) AS "Station"/.exec(sql)?.[1];
  if (!station) throw new Error("Missing the floor station code projection.");
  using db = new Database(":memory:");
  const display = db.query(`WITH r(display_tag) AS (VALUES
    ('DET-L01-OP10'), ('DET-L01-OP20'), ('DET-L01-RB01'), ('DET-L01-OP40'), ('DET-L01-CV01'), ('DET-L01-RB02'))
    SELECT ${station} FROM r`);
  expect(display.values()).toEqual([["OP10"], ["OP20"], ["RB01"], ["OP40"], ["CV01"], ["RB02"]]);
  expect(sql).toMatch(/r\.display_tag[^\n]+ AS "Equipment"/);
  expect(sql).toContain('r.asset AS "Asset ID"');
  const code = panel?.fieldConfig?.overrides.find(({ matcher }) => matcher.options === "Station");
  expect(code?.properties).toContainEqual({
    id: "links",
    value: [
      expect.objectContaining({
        url: expect.stringContaining(
          `/d/acme-edge/edge-operations?from=\${__from}&to=\${__to}&var-run=\${resolved_run:percentencode}&var-shift=\${shift:percentencode}&var-asset=\${__data.fields["Asset ID"]:percentencode}`,
        ),
      }),
    ],
  });
});

test("the floor incident table links real sources and never assigns a source to empty-state rows", async () => {
  const dashboard: Dashboard = await Bun.file(join(checkedIn, "01-plant-overview.json")).json();
  const panel = dashboard.panels.find(({ title }) => title === "Open incident evidence");
  const sql = panel?.targets?.[0]?.rawSql ?? "";
  const detail = /(jsonb_build_object\('[^']+', i\.root_asset\))::text AS detail/.exec(sql)?.[1];
  const fallback = /NULL::timestamptz, ('[^']*')::text\s+WHERE NOT EXISTS/.exec(sql)?.[1];
  if (!detail || !fallback) throw new Error("Missing incident and empty-state link payloads.");
  using db = new Database(":memory:");
  const rows = db
    .query<
      { payload: string },
      []
    >(`WITH i(root_asset) AS (VALUES ('compressor-001'), ('press-op40'))
    SELECT ${detail.replace("jsonb_build_object", "json_object")} AS payload FROM i
    UNION ALL SELECT ${fallback}`)
    .all();
  expect(rows.map(({ payload }) => JSON.parse(payload))).toEqual([
    { Source: "compressor-001" },
    { Source: "press-op40" },
    {},
  ]);
  expect(panel?.transformations).toContainEqual(
    expect.objectContaining({
      id: "extractFields",
      options: { source: "Incident detail", format: "json", replace: false },
    }),
  );
  const linkedFields = panel?.fieldConfig?.overrides.filter(({ properties }) =>
    properties.some(({ id }) => id === "links"),
  );
  expect(linkedFields?.map(({ matcher }) => matcher.options)).toEqual(["Source"]);
  expect(linkedFields?.[0]?.properties).toContainEqual({
    id: "links",
    value: [
      expect.objectContaining({
        url: expect.stringContaining(
          `/d/acme-incidents/incident-evidence?from=\${__from}&to=\${__to}&var-run=\${resolved_run:percentencode}&var-shift=\${shift:percentencode}&var-asset=\${__value.raw:percentencode}`,
        ),
      }),
    ],
  });
  expect(panel?.links).toContainEqual(
    expect.objectContaining({ url: expect.stringContaining("/d/acme-incidents/") }),
  );
});

test("floor and energy Stat selectors retain text coverage alongside numeric readings", async () => {
  for (const [file, reading] of [
    ["01-plant-overview.json", "Age (s)"],
    ["04-energy-utilities.json", "Measured energy"],
  ] as const) {
    const dashboard: Dashboard = await Bun.file(join(checkedIn, file)).json();
    const stat = dashboard.panels.find((panel) =>
      panel.targets?.some(({ rawSql }) => rawSql.includes('AS "Coverage"')),
    );
    const pattern = stat?.options?.reduceOptions?.fields.match(/^\/(.*)\/$/)?.[1];
    if (pattern === undefined) throw new Error(`${file} defaults to numeric-only reductions.`);
    const included = new RegExp(pattern);
    expect([reading, "Coverage"].filter((field) => included.test(field))).toEqual([
      reading,
      "Coverage",
    ]);
  }
});

test("an exact serial clicked from the packing station still shows its inspection attempts", () => {
  const check = result(runCheckedIn("--check"));
  using db = new Database(":memory:");
  for (const title of [
    "Diameter drift against recipe tolerance",
    "Inspection attempts and tool wear",
  ]) {
    const sql = panelSql(check, "acme-quality", title);
    const where = /(WHERE p\.station = 'conveyor-inspect'[\s\S]+?)\s+AND p\.occurred_at >=/.exec(
      sql,
    )?.[1];
    if (!where) throw new Error(`Cannot find the inspection selection in ${title}.`);
    const results = db.query(`WITH s(asset, serial) AS (VALUES (?1, ?2)),
      p(station, serial_id) AS (VALUES ('conveyor-inspect', 'run:1'), ('conveyor-inspect', 'run:2'), ('robot-pack', 'run:2'))
      SELECT p.serial_id FROM s CROSS JOIN p ${where} ORDER BY p.serial_id`);
    expect(results.values("robot-pack", "run:2")).toEqual([["run:2"]]);
    expect(results.values("robot-pack", "")).toEqual([]);
    expect(results.values("cnc-op10", "")).toEqual([["run:1"], ["run:2"]]);
  }
});

test("audit recording reveals an escape without backdating sibling shipments or replacing the gauge", () => {
  const check = result(runCheckedIn("--check"));
  using db = new Database(":memory:");
  db.run(`ATTACH ':memory:' AS public`);
  db.exec(`CREATE TABLE public.ops_orders AS SELECT 'run' run_id, 'order' order_id, 7 lot_seq, 'DET-A' product, 'A1' revision;
    CREATE TABLE public.ops_quality_audits AS SELECT 'run' run_id, 'order' order_id, 'A' serial_id, 'audit' audit_id,
      40.03 measured_mm, 39.98 lower_mm, 40.02 upper_mm, 1 inspected_at, 2 measured_at, 4 recorded_at, 1 escaped;
    CREATE TABLE public.ops_parts(run_id,order_id,serial_id,station,occurred_at,history);
    INSERT INTO public.ops_parts VALUES
      ('run','order','A','conveyor-inspect',1,'[{"inspection":{"readings":[{"decision":"accept"}]}}]'),
      ('run','order','B','conveyor-inspect',2,NULL), ('run','order','B','robot-pack',6,NULL),
      ('run','order','C','robot-pack',3,NULL), ('run','other','D','cnc-op10',3,NULL),
      ('other','order','E','cnc-op10',3,NULL), ('run','order','F','cnc-op10',6,NULL);
    CREATE TABLE public.ops_business_audit(run_id,action_id,occurred_at,cause,state);
    INSERT INTO public.ops_business_audit VALUES ('run','A:conveyor-inspect',1,'completion:1','conveyor-inspect'),
      ('run','B:conveyor-inspect',2,'completion:2','conveyor-inspect'), ('run','B:robot-pack',6,'completion:4','shipped'),
      ('run','C:robot-pack',3,'completion:3','unresolved');`);
  function replay(title: string) {
    const sql = panelSql(check, "acme-quality", title);
    return db.query(`WITH selected(run_id,asset,serial) AS (VALUES ('run','robot-pack',?2)),
      windows(starts_at,ends_at) AS (SELECT 1,3 WHERE false),
      audit_windows(starts_at,ends_at) AS (VALUES (?3,?1))
      ${sql.slice(sql.indexOf(", audits AS")).replaceAll("-> -1", "-> '$[#-1]'")}`);
  }
  const audits = replay("Later audits / original gauge");
  const lot = replay("Proposed containment / lot review");
  expect(audits.all(4, "A", 3)).toEqual([]);
  expect(lot.all(4, "A", 3)).toEqual([]);
  expect(audits.all(6, "A", 5)).toEqual([]);
  expect(lot.all(6, "A", 5)).toEqual([]);
  expect(audits.all(6, "A", 4)).toEqual([
    expect.objectContaining({ Audit: "Escape", Serial: "A", Lot: 7, "Original gauge": "accept" }),
  ]);
  const siblings = [
    ["Unsent candidate", "A", 7, 1, "order"],
    ["Unsent candidate", "B", 7, 2, "order"],
    ["Unresolved", "C", 7, 3, "order"],
  ];
  expect(lot.values(6, "A", 3)).toEqual(siblings);
  expect(lot.values(7, "A", 3)[1]).toEqual(["Trace-back", "B", 7, 6, "order"]);
  expect(audits.all(6, "B", 3)).toEqual([]);
  expect(lot.values(6, "B", 3)).toEqual(siblings);
  for (const serial of ["D", "E", "F"]) expect(lot.all(6, serial, 3)).toEqual([]);
});

test("MQTT coverage uses the individual health observations even when conveyor power is absent", () => {
  const check = result(runCheckedIn("--check"));
  using db = new Database(":memory:");
  for (const [tag, expected] of [
    ["CV01", 1],
    ["P01", 0],
  ] as const) {
    const sql = panelSql(check, "acme-edge", `MQTT / ${tag} delivery coverage`);
    expect(sql).toContain("JOIN public.kpi_asset_health");
    const projection = /SELECT date_bin[^\n]+\n([\s\S]+?)\n {2}FROM selected/.exec(sql)?.[1];
    if (!projection) throw new Error(`Missing ${tag} coverage measure.`);
    const coverage =
      db.query(`WITH h(health_conveyor_inspect,health_pump_coolant) AS (VALUES (0,NULL)),
      s(asset) AS (VALUES ('*')) SELECT ${projection} FROM h CROSS JOIN s`);
    expect(coverage.values()).toEqual([[expected]]);
  }
});

test("the executive opportunity range stays unknown without qualified matches and independent of releases", () => {
  const sql = panelSql(
    result(runCheckedIn("--check")),
    "acme-executive",
    "Last shift slice / estimated lost opportunity",
  );
  const projection =
    /\nSELECT ([\s\S]+?)\nFROM selected s CROSS JOIN LATERAL public\.ops_loss_estimate\(s\.run_id, s\.lo, s\.hi, s\.shift\) m$/.exec(
      sql,
    )?.[1];
  if (!projection) throw new Error("Missing the shift-scoped line loss estimate.");
  using db = new Database(":memory:");
  const estimates = db.query(`WITH m(low,estimate,high,matched_windows,basis) AS (VALUES
    (NULL,NULL,NULL,1,'insufficient'), (2,3.5,5,2,'same recipe')) SELECT ${projection} FROM m ORDER BY matched_windows`);
  expect(estimates.values()).toEqual([
    [null, null, null, 1, "insufficient"],
    [2, 3.5, 5, 2, "same recipe"],
  ]);
});

test("the run register does not reveal restarts at or after the replay cutoff", () => {
  const sql = panelSql(result(runCheckedIn("--check")), "acme-overview", "Runs in range");
  const expression = /SELECT r\.started_at AS "Run started",\s*([^,]+) AS "Run ended"/.exec(
    sql,
  )?.[1];
  if (!expression) throw new Error("Cannot find the run-end projection.");
  using db = new Database(":memory:");
  const results = db.query(`WITH r(ended_at) AS (VALUES (12)), i(to_at) AS (VALUES (?1))
    SELECT ${expression} FROM r CROSS JOIN i`);
  expect(results.values(11)).toEqual([[null]]);
  expect(results.values(12)).toEqual([[null]]);
  expect(results.values(13)).toEqual([[12]]);
});

test("generation from a fresh checkout repairs missing or drifted outputs deterministically", async () => {
  await using files = await fixture();
  expect(files.run("--check").stderr.toString()).toContain("01-plant-overview.json is missing");
  expect(files.run().exitCode).toBe(0);
  const first = result(files.run("--check"));
  const path = join(files.output, "02-line-oee.json");
  await Bun.write(path, '{"title":"wrong line"}');
  const stale = files.run("--check");
  expect(stale.exitCode).not.toBe(0);
  expect(stale.stderr.toString()).toContain("02-line-oee.json is missing or stale");
  expect(files.run().exitCode).toBe(0);
  expect(result(files.run("--check")).artifacts).toEqual(first.artifacts);
});

test("check refuses extra provisioned dashboards without removing them", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  const extra = join(files.output, "archive/retired.json");
  await Bun.write(extra, "{}");
  const check = files.run("--check");
  expect(check.exitCode).not.toBe(0);
  expect(check.stderr.toString()).toContain("archive/retired.json");
  expect(await Bun.file(extra).text()).toBe("{}");
});
