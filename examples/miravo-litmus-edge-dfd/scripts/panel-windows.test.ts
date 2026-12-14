import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { energy } from "./views/energy.ts";
import { edge, incidents } from "./views/evidence.ts";
import { executive } from "./views/executive.ts";
import { maintenance } from "./views/maintenance.ts";
import { color } from "./views/model.ts";
import { floor, production } from "./views/production.ts";
import { quality } from "./views/quality.ts";

test("saved viewPanel links still open the same evidence after layout changes", () => {
  for (const [view, id, evidence] of [
    [floor, 3, "Evidence at range end"],
    [floor, 4, "station evidence"],
    [floor, 5, "Open incident"],
    [floor, 6, "rolling OEE"],
    [floor, 7, "Runs in range"],
    [quality, 2, "Later audits"],
    [quality, 3, "containment"],
    [quality, 4, "Diameter drift"],
    [quality, 5, "Inspection attempts"],
    [maintenance, 4, "Service request"],
    [maintenance, 7, "Machining load"],
    [maintenance, 8, "vibration axes"],
    [incidents, 2, "Correlated incidents"],
    [incidents, 4, "Independent station symptoms"],
    [executive, 2, "previous day"],
    [executive, 3, "lost opportunity"],
    [executive, 4, "production"],
    [executive, 5, "Accepted mix"],
    [executive, 6, "Order release"],
    [energy, 2, "Meter totals"],
    [energy, 3, "demand by load"],
    [energy, 4, "reported peak"],
    [energy, 5, "shop-air header"],
    [energy, 6, "cooling supply"],
    [energy, 7, "discharge flow"],
    [energy, 8, "motor current"],
  ] as const) {
    const target = view.model.panels.find((item) => item.id === id);
    if (!target || !("targets" in target))
      throw new Error(`Missing ${view.model.uid}?viewPanel=${id}`);
    expect(target.title).toContain(evidence);
  }
});

function query(view: typeof production, title: string) {
  for (const panel of view.model.panels) {
    if ("targets" in panel && panel.title === title && panel.targets[0])
      return panel.targets[0].rawSql;
  }
  throw new Error(`Missing ${title} query.`);
}

test("a serial follows its run but cannot hide another run's genealogy after the run selector changes", () => {
  using db = new Database(":memory:");
  db.exec(`ATTACH ':memory:' AS public;
    CREATE TABLE public.ops_runs(run_id, started_at, ended_at);
    INSERT INTO public.ops_runs VALUES ('A',1,3),('B',3,5);
    CREATE TABLE public.ops_orders(run_id,order_id,product,revision,lot_seq);
    INSERT INTO public.ops_orders VALUES ('A','first','DET-A','A1',1), ('B','next','DET-B','B1',1);
    CREATE TABLE public.ops_parts(run_id,order_id,serial_id,station,occurred_at,disposition);
    INSERT INTO public.ops_parts VALUES ('A','first','A:1','robot-pack',1,'good'),
      ('A','first','A:2','robot-pack',2,'good'),('B','next','B:1','robot-pack',4,'good');`);
  const sql = query(quality, "Serial route and disposition history");
  const selection = sql
    .slice(sql.indexOf(", selected AS"), sql.indexOf(", windows AS"))
    .replaceAll("greatest(", "max(")
    .replaceAll("least(", "min(");
  const history =
    db.query(`WITH input(resolved,shift,asset,serial,from_at,to_at) AS (VALUES (?1,'All','*',?2,1,5)),
    windows(starts_at,ends_at) AS (VALUES (1,5)) ${selection}
    ${sql.slice(sql.lastIndexOf("\nSELECT ")).replaceAll("SELECT FROM", "SELECT 1 FROM")}`);
  expect(history.all("A", "A:1")).toEqual([expect.objectContaining({ Serial: "A:1" })]);
  expect(history.all("A", "A:3")).toEqual([]);
  expect(history.all("B", "A:1")).toEqual([expect.objectContaining({ Serial: "B:1" })]);
});

test("a source drill shows only overlapping affected stations, not every stop or a duplicate per correlation", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE selected(asset,run_id,to_at);
    INSERT INTO selected VALUES ('compressor-001','A',30);
    CREATE TABLE incident_slices(root_asset,affected_ids,started_at,ended_at,window_start,status);
    INSERT INTO incident_slices VALUES ('compressor-001','press',3,7,0,'closed'),('compressor-001','press',4,8,0,'closed');
    ALTER TABLE incident_slices ADD COLUMN event_id;
    CREATE TABLE overlaps(event_id,started_at);
    CREATE TABLE equipment(asset,tag,name);
    CREATE TABLE windows(starts_at,ends_at);
    INSERT INTO windows VALUES (0,10);
    CREATE TABLE events(station,clipped_start,clipped_end,started_at,ended_at,status);
    INSERT INTO events VALUES ('press',1,3,1,3,'closed'),('press',3,6,3,6,'closed'),
      ('robot',4,6,4,6,'closed'), ('press',8,9,8,9,'closed'), ('press',1,NULL,1,NULL,'unknown');
    ALTER TABLE events ADD COLUMN event_id;`);
  function stations(view: typeof production, title: string) {
    const sql = query(view, title);
    const fragment = sql
      .slice(sql.indexOf(", stops AS"), sql.lastIndexOf("\nSELECT "))
      .replace(/CROSS JOIN LATERAL public.ops_downtime\([^)]+\) d/, "CROSS JOIN events d")
      .replaceAll(/public.ops_(downtime|incidents)\([^)]+\) x/g, "overlaps x")
      .replaceAll("greatest(", "max(")
      .replaceAll("least(", "min(")
      .replaceAll("= ANY(i.affected_ids)", "= i.affected_ids")
      .replaceAll("SELECT FROM", "SELECT 1 FROM");
    return db
      .query(
        `WITH dummy AS (SELECT 1) ${fragment} SELECT station,span_start,span_end FROM stops ORDER BY span_start,span_end`,
      )
      .values();
  }
  expect(stations(incidents, "Independent station symptoms")).toEqual([["press", 3, 6]]);
  expect(stations(production, "Stop register")).toEqual([]);
  db.run("UPDATE selected SET asset='press'");
  expect(stations(production, "Stop register")).toEqual([
    ["press", 1, null],
    ["press", 1, 3],
    ["press", 3, 6],
    ["press", 8, 9],
  ]);
});

test("each shift asks for possible event overlap from its own start but observes status through the replay cutoff", () => {
  using db = new Database(":memory:");
  for (const [view, title] of [
    [incidents, "Correlated incidents"],
    [incidents, "Independent station symptoms"],
    [production, "Stop register"],
    [floor, "Open incident evidence"],
  ] as const) {
    const sql = query(view, title);
    const calls = [
      ...sql.matchAll(/CROSS JOIN LATERAL public\.ops_(downtime|incidents)\(([^)]+)\)/g),
    ];
    expect(calls.length).toBe(title === "Independent station symptoms" ? 2 : 1);
    for (const [, , args] of calls) {
      const ranges =
        db.query(`WITH s(run_id,lo,hi,to_at) AS (VALUES ('A',1,24,27)), w(starts_at,ends_at) AS (VALUES (2,6),(15,20))
        SELECT ${args} FROM s CROSS JOIN w ORDER BY w.starts_at`);
      expect(ranges.values()).toEqual([
        ["A", 2, 27],
        ["A", 15, 27],
      ]);
    }
  }
});

function trace(view: typeof production, title: string, series: string) {
  for (const panel of view.model.panels) {
    if (!("targets" in panel) || panel.title !== title) continue;
    const field = panel.fieldConfig.overrides.find(({ matcher }) => matcher.options === series);
    if (field) return new Map(field.properties.map(({ id, value }) => [id, value]));
  }
  throw new Error(`Missing ${title} / ${series} trace.`);
}

test("pressure buckets start inside each shift and leave a null between disjoint slices", () => {
  using db = new Database(":memory:");
  db.exec(`ATTACH ':memory:' AS public;
    CREATE TABLE public.sensor_history(time,asset,tag,value);
    INSERT INTO public.sensor_history VALUES (0,'compressor-001','header_pressure',99),
      (1,'compressor-001','header_pressure',5),(3,'compressor-001','header_pressure',7),
      (4,'compressor-001','header_pressure',8),(5,'compressor-001','header_pressure',99),
      (9,'compressor-001','header_pressure',4),(12,'compressor-001','header_pressure',3);
    CREATE TABLE selected(lo,hi); INSERT INTO selected VALUES (0,13);
    CREATE TABLE windows(starts_at,ends_at); INSERT INTO windows VALUES (1,5),(9,12),(12,13);`);
  const sql = query(floor, "Shop air · compressor AC01");
  const trend = sql
    .slice(sql.indexOf(", bucket AS"))
    .replace(/make_interval\(.+ AS step/, "3 AS step")
    .replace(/date_bin\(([^,]+), ([^,]+), ([^)]+)\)/, "($3 + (($2 - $3) / $1) * $1)")
    .replace("LATERAL generate_series(b.lo, b.hi, b.step) AS t(time)", "steps t")
    .replaceAll("t.time", "(b.lo + t.n * b.step)");
  const pressure = db.query(
    `WITH RECURSIVE steps(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM steps WHERE n<13) ${trend}`,
  );
  expect(pressure.values()).toEqual([
    [1, 6],
    [4, 8],
    [5, null],
    [9, 4],
    [12, 3],
  ]);
  db.run("DELETE FROM windows");
  expect(pressure.values()).toEqual([]);
});

test("MQTT bars start at the reported bucket boundary, never in the previous gap", () => {
  for (const code of ["CV01", "P01"]) {
    const title = `MQTT / ${code} delivery coverage`;
    const series = trace(edge, title, `${code} health proxy present`);
    expect(series.get("custom.drawStyle")).toBe("bars");
    expect(series.get("custom.barAlignment")).toBe(1);
  }
});

test("finish machining and transfer demand remain distinguishable without color", () => {
  const style = (code: string) =>
    trace(energy, "Reported demand by load", code).get("custom.lineStyle") ?? { fill: "solid" };
  expect(style("OP20")).not.toEqual(style("RB01"));
});

function energyPeriods(db: Database, title: string) {
  const sql = query(energy, title);
  return db.query(`WITH p(kwh,peak_kw,good,usd_per_good,energy_coverage) AS
    (VALUES (2.0,3,1,NULL,'complete'),(2.0,3,4,0.06,'complete'),(2.0,3,0,NULL,'complete'))
    ${sql.slice(sql.indexOf("SELECT p.kwh"), sql.lastIndexOf("FROM selected"))} FROM p`);
}

test("meter totals, coverage and individual per-pack readings share one query snapshot", () => {
  using db = new Database(":memory:");
  const groups = energy.model.panels.flatMap((panel) => {
    if (panel.type !== "stat" || !("targets" in panel)) return [];
    expect(panel.targets).toHaveLength(1);
    const pattern = panel.options.reduceOptions?.fields.match(/^\/(.*)\/$/)?.[1];
    if (!pattern) throw new Error(`Missing field selector for ${panel.title}.`);
    const selector = new RegExp(pattern);
    const names = energyPeriods(db, panel.title).columnNames.map((name) => {
      const override = panel.fieldConfig.overrides.find(({ matcher }) => matcher.options === name);
      const label = override?.properties.find(({ id }) => id === "displayName")?.value;
      return typeof label === "string" ? label : name;
    });
    return [names.filter((name) => selector.test(name))];
  });
  expect(groups).toEqual([["Energy", "Peak", "Coverage", "Usage", "Est. cost"]]);
});

test("complete meters still require eligible pack counts for intensity", () => {
  using db = new Database(":memory:");
  const periods = energyPeriods(db, "Meter totals and usage per good pack");
  expect(periods.all()).toEqual([
    expect.objectContaining({ Usage: null, "Est. cost": null }),
    expect.objectContaining({ Usage: 0.5, "Est. cost": 0.06 }),
    expect.objectContaining({ Usage: null, "Est. cost": null }),
  ]);
});

test("register shows stock-blocked requests without inventing an acceptance or borrowing another run", async () => {
  const sql = query(executive, "Order release register");
  const schema = await Bun.file(`${import.meta.dir}/../postgresql/business.sql`).text();
  const view = /CREATE OR REPLACE VIEW ops_requests AS\s+([^;]+);/i.exec(schema)?.[1];
  if (!view) throw new Error("Missing the reader projection for requests before reservation.");
  using db = new Database(":memory:");
  db.exec(`ATTACH ':memory:' AS public;
    CREATE TABLE public.business_requests(run_id,order_id,product,quantity,planned_at,request_seq);
    CREATE VIEW public.ops_requests AS ${view};
    INSERT INTO public.business_requests(run_id,order_id,product,quantity,planned_at) VALUES ('A','blocked','DET-A',7,4), ('B','other','DET-B',9,4), ('A','late','DET-A',3,2), ('A','outside','DET-A',3,5);
    CREATE TABLE public.ops_orders(run_id,order_id,product,quantity,planned_at,lot_seq,revision,material,accepted_at);
    INSERT INTO public.ops_orders VALUES ('A','late','DET-A',3,2,1,'A1','4140',5);`);
  expect(
    Object.keys(
      db.query<Record<string, unknown>, []>("SELECT * FROM public.ops_requests LIMIT 1").get() ??
        {},
    ).sort(),
  ).toEqual(["order_id", "planned_at", "product", "quantity", "run_id"]);
  const register =
    db.query(`WITH selected(run_id,lo,hi) AS (VALUES ('A',1,6)), windows(starts_at,ends_at) AS (VALUES (1,5))
    ${sql.slice(sql.lastIndexOf("\nSELECT ")).replaceAll("SELECT FROM", "SELECT 1 FROM")}`);
  expect(register.all()).toEqual([
    expect.objectContaining({
      Requested: 4,
      Accepted: null,
      Recipe: "DET-A",
      "Requested quantity": 7,
      "Order ID": "blocked",
    }),
    expect.objectContaining({ Requested: 2, Accepted: null, "Order ID": "late" }),
  ]);
});

test("floor age and receipt lookback end with the selected shift, including adjacent slices", () => {
  using db = new Database(":memory:");
  db.exec(`ATTACH ':memory:' AS public;
    CREATE TABLE public.ops_parts(run_id,station,occurred_at);
    INSERT INTO public.ops_parts VALUES ('A','press',99), ('A','press',105), ('A','press',110);
    CREATE TABLE windows(starts_at,ends_at);
    INSERT INTO windows VALUES (0,100),(100,105);
    CREATE TABLE selected(run_id,hi);
    INSERT INTO selected VALUES ('A',110);`);
  const age = query(floor, "Evidence at range end")
    .split("extract(epoch FROM ")[1]
    ?.split(')::double precision AS "Age (s)"')[0];
  const receipt = query(floor, "Line 01 / station evidence")
    .split("LEFT JOIN LATERAL (")
    .at(-1)
    ?.split(") seen")[0];
  if (!age || !receipt) throw new Error("Missing observation or receipt time.");
  const evidence = db.query(`WITH r(asset) AS (VALUES ('press')), p(last_seen) AS (VALUES (104))
    SELECT ${age}, (${receipt.replaceAll("interval '2 minutes'", "120").replaceAll("greatest(", "max(")})
    FROM selected s CROSS JOIN r CROSS JOIN p`);
  expect(evidence.values()).toEqual([[1, 99]]);
  db.run("DELETE FROM windows WHERE ends_at = 100");
  expect(evidence.values()).toEqual([[1, null]]);
});

test("an empty shift has no stations or route counts, unlike a shift with missing delivery", () => {
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE selected(asset); INSERT INTO selected VALUES ('*');
    CREATE TABLE equipment(asset,name,position); INSERT INTO equipment VALUES ('press','Press',4);
    CREATE TABLE devices(asset,quality); INSERT INTO devices VALUES ('press','missing');
    CREATE TABLE windows(starts_at,ends_at);`);
  const routesFor = (sql: string) =>
    sql
      .slice(sql.indexOf(", routes AS"), sql.indexOf("\n)", sql.indexOf(", routes AS")) + 2)
      .replace(/CROSS JOIN LATERAL public.ops_routes\([^)]+\)/, "CROSS JOIN devices");
  const delivery = query(edge, "Device delivery · shift end");
  const counts = db.query(
    `WITH dummy AS (SELECT 1) ${routesFor(delivery)} ${delivery.slice(delivery.lastIndexOf("\nSELECT "))}`,
  );
  const stations = db.query(
    `WITH dummy AS (SELECT 1) ${routesFor(query(floor, "Line 01 / assembly → packing"))} SELECT asset FROM routes`,
  );
  expect(stations.values()).toEqual([]);
  expect(counts.get()).toBeNull();
  db.run("UPDATE selected SET asset='press'");
  expect(stations.values()).toEqual([]);
  expect(counts.get()).toBeNull();
  db.run("INSERT INTO windows VALUES (1,10)");
  expect(stations.values()).toEqual([["press"]]);
  expect(counts.get()).toEqual({ Recent: 0, Stale: 0, Bad: 0, "Missing or unknown": 1 });
});

test("the floor board follows process order and withholds physical state on stale delivery", () => {
  using db = new Database(":memory:");
  function board(title: string) {
    const sql = query(floor, title);
    const state = /CASE WHEN coalesce\(r\.quality[\s\S]+?END AS "State"/.exec(sql)?.[0];
    const selection = /WHERE r\.position[^)]+/.exec(sql)?.[0];
    if (!state || !selection) throw new Error(`Missing station evidence in ${title}.`);
    return db
      .query(`WITH r(position,quality) AS (VALUES (6,'fresh'),(4,'recent'),(3,'bad'),
      (1,'recent'),(5,'stale'),(2,'fresh'),(7,'recent')),
      d(position,category) AS (VALUES (4,'down_unplanned'),(5,'down_unplanned'),(6,'starved')),
      seen(position,at) AS (VALUES (1,90),(3,91),(4,92))
      SELECT r.position, ${state} FROM r LEFT JOIN d USING(position) LEFT JOIN seen USING(position)
      ${selection}`)
      .values();
  }
  expect(board("Line 01 / machining → transfer")).toEqual([
    [1, "receipt_seen"],
    [2, "unknown"],
    [3, "unknown"],
  ]);
  expect(board("Line 01 / assembly → packing")).toEqual([
    [4, "down_unplanned"],
    [5, "unknown"],
    [6, "starved"],
  ]);
});

test("timeline emits null at every gap and at the very last confirmed stop end", () => {
  const sql = query(production, "Verified station intervals");
  using db = new Database(":memory:");
  const timeline = db.query(`WITH stops(station,category,span_start,span_end,event_id) AS (VALUES
    ('cnc-op10','blocked',1,2,'a'), ('cnc-op10','starved',4,5,'b'), ('cnc-op10','idle',6,NULL,'c'))
    ${sql.slice(sql.indexOf(", recent AS")).replaceAll(/\(array_agg\(d.category ORDER BY [^\n]+\n {4}FILTER \(WHERE d.station = ('[^']+')\)\)\[1\]/g, "max(d.category) FILTER (WHERE d.station = $1)")}`);
  expect(timeline.values().map(([time, , state]) => [time, state])).toEqual([
    [1, "blocked"],
    [2, null],
    [4, "starved"],
    [5, null],
  ]);
});

test("Edge headline distinguishes conflicting closure from open and closed reports", () => {
  const sql = query(incidents, "Edge reports · check gaps");
  const projection = sql
    .slice(sql.lastIndexOf("\nSELECT "))
    .replaceAll("SELECT FROM", "SELECT 1 FROM")
    .replace("= ANY(i.affected_ids)", "= i.affected_ids");
  using db = new Database(":memory:");
  db.exec(`CREATE TABLE windows(id); INSERT INTO windows VALUES (1);
    CREATE TABLE equipment(asset); INSERT INTO equipment VALUES ('robot');
    CREATE TABLE incidents(status,affected_ids); INSERT INTO incidents VALUES ('unknown','robot');`);
  const summary = db.query(projection);
  expect(summary.get()).toEqual({
    Recorded: 1,
    "Confirmed open": 0,
    "Unknown status": 1,
    "Affected assets": 1,
  });
  db.run("UPDATE incidents SET status='closed'");
  expect(summary.get()).toEqual({
    Recorded: 1,
    "Confirmed open": 0,
    "Unknown status": 0,
    "Affected assets": 1,
  });
  db.run("INSERT INTO incidents VALUES ('open','robot'), ('unknown','robot')");
  expect(summary.get()).toEqual({
    Recorded: 3,
    "Confirmed open": 1,
    "Unknown status": 1,
    "Affected assets": 1,
  });
  db.run("DELETE FROM windows");
  expect(summary.get()).toBeNull();
});

test("missing runs and unmatched shifts use the unknown color on the floor and in comparisons", () => {
  for (const [view, title, field, label] of [
    [floor, "Evidence at range end", "Coverage", "No run in range"],
    [floor, "Evidence at range end", "Coverage", "No matching shift"],
    [executive, "Same shift / previous day", "Evidence", "No match"],
  ] as const) {
    expect(trace(view, title, field).get("mappings")).toMatchObject([
      { type: "value", options: { [label]: { text: label, color: color.unknown } } },
    ]);
  }
});

test("the floor explains the first unavailable OEE factor without hiding stale delivery", () => {
  const sql = query(floor, "Evidence at range end");
  const coverage = sql.slice(sql.lastIndexOf("CASE WHEN s.run_id"), sql.lastIndexOf(" END AS") + 4);
  using db = new Database(":memory:");
  db.exec("CREATE TABLE windows(starts_at,ends_at); INSERT INTO windows VALUES (1,10)");
  const label = db.query(`SELECT ${coverage} FROM (SELECT 'run' AS run_id) s,
    (SELECT ? AS state, ? AS availability, ? AS performance, ? AS quality) p`);
  expect(label.values("unknown", null, null, 1)).toEqual([["availability_gap"]]);
  expect(label.values("unknown", 1, null, null)).toEqual([["performance_gap"]]);
  expect(label.values("unknown", 1, 0.9, null)).toEqual([["quality_gap"]]);
  expect(label.values("stale", null, null, null)).toEqual([["stale"]]);
  expect(label.values("observed", 1, 0.9, 1)).toEqual([["observed"]]);
  expect(label.values("missing", null, null, null)).toEqual([["missing"]]);
  db.run("DELETE FROM windows");
  expect(label.values("missing", null, null, null)).toEqual([["No matching shift"]]);
});
