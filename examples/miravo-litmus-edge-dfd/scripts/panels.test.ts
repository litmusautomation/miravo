import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "detroit-panels-"));
  const input = join(root, "grafana/dashboards");
  const output = join(root, "grafana/appliance/dashboards");
  const script = join(root, "scripts/panels.ts");
  await cp(join(import.meta.dir, "panels.ts"), script);
  await cp(join(import.meta.dir, "../grafana/dashboards"), input, { recursive: true });
  return {
    input,
    output,
    run: (...args: string[]) => Bun.spawnSync([process.execPath, script, ...args]),
    [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
  };
}

test("appliance generation preserves dashboard navigation, presentation and event queries", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  let converted = 0;
  let events = 0;
  const names = Array.from(new Bun.Glob("*.json").scanSync(files.output));
  expect(names).toHaveLength(4);
  for (const name of names) {
    const original = await Bun.file(join(files.input, name)).json();
    const generated = await Bun.file(join(files.output, name)).json();
    for (const [i, panel] of original.panels.entries()) {
      if (panel.datasource.uid === "plant-events") {
        events += panel.targets.length;
        continue;
      }
      const result = generated.panels[i];
      expect(result.datasource.uid).toBe("plant-events");
      expect(result.targets).toHaveLength(panel.targets.length);
      for (const [j, target] of panel.targets.entries()) {
        expect(result.targets[j]).toMatchObject({
          refId: target.refId,
          datasource: result.datasource,
          format: target.resultFormat,
          rawSql: expect.stringContaining("$__timeFilter(time)"),
        });
        converted++;
      }
      result.targets = panel.targets;
      result.datasource = panel.datasource;
    }
    expect(generated).toEqual(original);
  }
  expect({ converted, events }).toEqual({ converted: 35, events: 7 });
});

test("check emits Grafana queries with panel bindings resolved and refuses stale output", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  const check = files.run("--check");
  expect(check.exitCode).toBe(0);
  const { queries } = JSON.parse(check.stdout.toString());
  const byRef = new Map<string, string>();
  for (const query of queries) {
    expect(query.rawSql).not.toMatch(/signal:|\$__interval|\$timeFilter|\$tag_tag/);
    byRef.set(query.refId, query.rawSql);
  }
  expect(byRef.size).toBe(42);
  for (const ref of ["22A", "22B"]) {
    expect(byRef.get(ref)).toContain("source = 'cnc-op10/vibration_rms'");
  }
  expect(byRef.get("22B")).toContain('"value" AS "anomaly"');
  expect(byRef.get("22B")).toContain("anomaly = 1");
  expect(byRef.get("23A")).toContain("$__timeGroupAlias(time,'30s',NULL)");
  expect(byRef.get("23A")).toContain("'vibration_x', 'vibration_y', 'vibration_z'");
  expect(byRef.get("38A")).toContain('AS "Header pressure"');
  expect(byRef.get("38B")).toContain('AS "Compressor kW"');
  await Bun.write(join(files.output, "02-line-oee.json"), "{}");
  const stale = files.run("--check");
  expect(stale.exitCode).not.toBe(0);
  expect(stale.stderr.toString()).toContain("02-line-oee.json");
});

test("check refuses extra provisioned dashboards without removing them", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  const extra = join(files.output, "archive/retired.json");
  await Bun.write(extra, "{}");
  const result = files.run("--check");
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("archive/retired.json");
  expect(await Bun.file(extra).text()).toBe("{}");
});

test("last selectors find each field's most recent non-null point inside the range", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  const { queries } = JSON.parse(files.run("--check").stdout.toString());
  using db = new Database(":memory:");
  db.run("ATTACH DATABASE ':memory:' AS public");
  function query(ref: string) {
    const target = queries.find((q: { refId: string }) => q.refId === ref);
    return db.query(target.rawSql.replaceAll("$__timeFilter(time)", "time BETWEEN ?1 AND ?2"));
  }
  db.run("CREATE TABLE public.kpi_predictive(time INTEGER, cnc_op10_tool_hours_to_change REAL)");
  db.run("INSERT INTO public.kpi_predictive VALUES (1, 8), (2, 7), (3, NULL), (4, 12)");
  const forecast = query("27A");
  expect(forecast.get(1, 3)).toEqual({ time: 2, cnc_op10_tool_hours_to_change: 7 });
  expect(forecast.get(3, 3)).toBeNull();
  db.run(`CREATE TABLE public.kpi_line1_oee(time INTEGER, cnc_op10_availability REAL,
    cnc_op20_availability REAL, robot_transfer_availability REAL, press_op40_availability REAL,
    conveyor_inspect_availability REAL, robot_pack_availability REAL)`);
  db.run(`INSERT INTO public.kpi_line1_oee(time, cnc_op10_availability, cnc_op20_availability)
    VALUES (1, 99, 92), (2, 0, NULL), (3, NULL, 85), (4, NULL, NULL)`);
  const stations = query("14A");
  expect(stations.get(2, 4)).toMatchObject({
    time: 3,
    "OP10 CNC roughing": 0,
    "OP20 CNC finishing": 85,
    "Robot pack": null,
  });
  expect(stations.get(3, 4)).toMatchObject({ "OP10 CNC roughing": null });
  expect(stations.get(4, 4)).toBeNull();
});

test("energy spreads suppress ranges with counter resets, even across missing readings", async () => {
  await using files = await fixture();
  expect(files.run().exitCode).toBe(0);
  const { panels } = await Bun.file(join(files.output, "04-energy-utilities.json")).json();
  using db = new Database(":memory:");
  db.run("ATTACH DATABASE ':memory:' AS public");
  db.run(
    "CREATE TABLE public.kpi_energy(time INTEGER, kwh_plant REAL, kwh_production REAL, kwh_utilities REAL)",
  );
  for (const [id, field] of [
    [34, "kwh_plant"],
    [35, "kwh_production"],
    [36, "kwh_utilities"],
  ] as const) {
    const panel = panels.find((p: { id: number }) => p.id === id);
    const sql = panel.targets[0].rawSql.replace("$__timeFilter(time)", "time BETWEEN ? AND ?");
    const range = db.query(sql);
    db.run("DELETE FROM public.kpi_energy");
    db.run(
      `INSERT INTO public.kpi_energy(time, ${field}) VALUES (2, 1000), (1, 990), (3, NULL), (4, 0), (5, 5), (6, 5), (7, 4), (8, 0), (8, 42)`,
    );
    expect(range.get(1, 2)).toEqual({ time: 2, [field]: 10 });
    expect(range.get(1, 5)).toBeNull();
    expect(range.get(4, 6)).toEqual({ time: 6, [field]: 5 });
    expect(range.get(4, 7)).toBeNull();
    expect(range.get(3, 3)).toBeNull();
    expect(range.get(8, 8)).toBeNull();
  }
});

test("an unreviewed source query stops generation before publishing any dashboard", async () => {
  await using files = await fixture();
  const path = join(files.input, "04-energy-utilities.json");
  const source = await Bun.file(path).text();
  await Bun.write(path, source.replaceAll("kwh_plant", "unavailable_field"));
  const result = files.run();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("04-energy-utilities.json changed");
  expect(await Bun.file(join(files.output, "01-plant-overview.json")).exists()).toBeFalse();
});
