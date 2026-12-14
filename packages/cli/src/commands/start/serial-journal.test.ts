import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
  ContentCatalog,
  createEngine,
  createEventBus,
  loadTemplate,
  type MiravoEvents,
} from "@miravo/core";
import { parseDocument } from "yaml";
import { orderTemplateGuard } from "./order-release.ts";
import { openSerialJournal } from "./serial-journal.ts";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

function fail(error: Error): never {
  throw error;
}

let home: string;
let path: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "miravo-journal-"));
  path = join(home, "journal", "serial.sqlite");
});
afterEach(async () => rm(home, { recursive: true, force: true }));

test("new journal files are private even in an existing directory", async () => {
  const file = join(home, "serial.sqlite");
  const close = openSerialJournal(file, createEventBus(), fail);
  close();
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

const detroitPath = resolve(
  import.meta.dir,
  "../../../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
);

test("release configuration rejects impossible file paths but waits for a usable payload", async () => {
  const release = join(home, "release.json");
  expect(() => orderTemplateGuard(join(path, "release.json"), path)).toThrow(
    "MIRAVO_ORDER_RELEASE",
  );
  expect(() => orderTemplateGuard(release, join(release, "serial.sqlite"))).toThrow(
    "MIRAVO_ORDER_RELEASE",
  );
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    const sidecar = `${path}${suffix}`;
    expect(() => orderTemplateGuard(sidecar, path)).toThrow("distinct");
    expect(() => orderTemplateGuard(join(sidecar, "release.json"), path)).toThrow("distinct");
  }
  for (const suffix of [".next", ".lock", ".lock-journal", ".lock-wal", ".lock-shm"]) {
    const reserved = `${release}${suffix}`;
    expect(() => orderTemplateGuard(release, reserved)).toThrow("distinct");
    expect(() => orderTemplateGuard(release, join(reserved, "db"))).toThrow("distinct");
  }
  const pending = join(home, "orders", "pending");
  for (const separator of new Set(["/", sep])) {
    for (const suffix of [".", "..", ""]) {
      expect(() => orderTemplateGuard(`${pending}${separator}${suffix}`, path)).toThrow(
        "MIRAVO_ORDER_RELEASE",
      );
    }
  }
  const directory = join(home, "orders");
  await mkdir(directory);
  expect(() => orderTemplateGuard(directory, path)).toThrow("MIRAVO_ORDER_RELEASE");
  expect(() => orderTemplateGuard(release, path)).not.toThrow();
  await Bun.write(release, "{");
  expect(() => orderTemplateGuard(release, path)).not.toThrow();
  expect(() => orderTemplateGuard(join(release, "nested", "order.json"), path)).toThrow(
    "MIRAVO_ORDER_RELEASE",
  );
});

test("release mode requires a separate absolute path, a journal and one compatible serial schedule", async () => {
  const release = join(home, "release.json");
  expect(() => orderTemplateGuard("relative", path)).toThrow("absolute");
  expect(() => orderTemplateGuard(release, undefined)).toThrow("MIRAVO_SERIAL_JOURNAL");
  expect(() => orderTemplateGuard(path, path)).toThrow("distinct");
  const guard = orderTemplateGuard(release, path);
  const template = await loadTemplate(detroitPath);
  expect(() => guard?.(template, 1)).toThrow("one template");
  expect(() => guard?.({ ...template, flows: [] }, 0)).toThrow("serial flow");
  const renamed = {
    ...template,
    flows: (template.flows ?? []).map((flow) => ({ ...flow, name: "Detroit" })),
  };
  expect(() => guard?.(renamed, 0)).toThrow("'detroit'");
  expect(() => orderTemplateGuard(undefined, path)?.(renamed, 0)).not.toThrow();
});

test("release guard rejects unsupported station scopes, swapped stations and incompatible recipes", async () => {
  const guard = orderTemplateGuard(join(home, "order"), path);
  const template = await loadTemplate(detroitPath);
  const flow = template.flows?.[0];
  const rough = flow?.stages[0];
  const finish = flow?.stages[1];
  if (!flow || rough?.mode !== "batch" || !rough.machining || !finish)
    throw new Error("Missing Detroit route");
  expect(() => guard?.(template, 0)).not.toThrow();
  [rough.stations, finish.stations] = [finish.stations, rough.stations];
  expect(() => guard?.(template, 0)).toThrow("route");
  [rough.stations, finish.stations] = [finish.stations, rough.stations];
  const recipe = rough.machining.recipes[0];
  if (!recipe) throw new Error("Missing recipe");
  recipe.nominal_mm = 42;
  expect(() => guard?.(template, 0)).toThrow("recipe");
  recipe.nominal_mm = 40;
  rough.machining.recipes.pop();
  expect(() => guard?.(template, 0)).toThrow("recipe");
  await expect(detroit(join(home, "order"), "detroit")).rejects.toThrow("route");
});

async function detroit(release?: string, name = "acme-detroit") {
  const catalog = new ContentCatalog({ cwd: import.meta.dir, miravoHome: home });
  const engine = createEngine({
    factoryName: "journal",
    seed: 42,
    timeMultiplier: 60,
    persistence: { enabled: false },
  });
  engine.setTemplateLoader(
    createRuntimeTemplateLoader(
      await buildRuntimeTemplateBundleMap(catalog),
      orderTemplateGuard(release, path),
    ),
  );
  let templatePath = detroitPath;
  if (release) {
    const model = "standby-generator.asset.yaml";
    await copyFile(join(dirname(templatePath), model), join(home, model));
    const source = parseDocument(await Bun.file(templatePath).text());
    source.setIn(["flows", 0, "serials", "pieces_per_lot"], 2);
    source.deleteIn(["flows", 0, "schedule", 0, "clean_min"]);
    templatePath = join(home, `${name}.miravo.yaml`);
    await Bun.write(templatePath, source.toString());
  }
  const result = await engine.execute({ type: "loadTemplate", templatePath });
  if (!result.success) throw new Error(result.error);
  return engine;
}

test("accelerated Detroit replays every station outcome in emission order without physical truth", async () => {
  const engine = await detroit();
  const events: MiravoEvents["flow:serial"][] = [];
  engine.bus.on("flow:serial", (event) => events.push(event));
  const close = openSerialJournal(path, engine.bus, fail);
  try {
    for (let i = 0; i < 60; i++) engine.scheduler.tick();
    using db = new Database(path, { readonly: true });
    const rows = db
      .query<
        {
          sequence: number;
          station: string;
          serialId: string;
          simulationSeconds: number;
          recordedAt: string;
          history: string;
          version: number;
        },
        []
      >("SELECT * FROM completions ORDER BY sequence")
      .all();
    expect(rows.length).toBeGreaterThan(60);
    expect(events.some((e) => e.trueDimensionMm !== undefined)).toBe(true);
    expect(rows).toHaveLength(events.length);
    expect(JSON.stringify(rows)).not.toContain("trueDimensionMm");
    for (const [i, event] of events.entries()) {
      const step = event.history.at(-1);
      expect(rows[i]).toMatchObject({
        version: 1,
        sequence: i + 1,
        station: event.station,
        runId: event.runId,
        serialId: event.serialId,
        simulationSeconds: step?.handedOff ?? step?.finished,
        recordedAt: expect.stringMatching(/Z$/),
        history: JSON.stringify(event.history),
      });
    }
    const stations = engine.getLines().flatMap((line) => line.stations);
    expect(stations.some((s) => s.scrap > 0)).toBe(true);
    expect(
      db
        .query(
          "SELECT station, sum(disposition='good') good, sum(disposition='scrap') scrap FROM completions GROUP BY station ORDER BY station",
        )
        .all(),
    ).toEqual(
      stations
        .map(({ id, good, scrap }) => ({ station: id, good, scrap }))
        .sort((a, b) => a.station.localeCompare(b.station)),
    );
  } finally {
    close();
  }
}, 30000);

test("reopening preserves sequence, releases the old writer and rejects duplicate station identities", () => {
  const bus = createEventBus();
  const failures: Error[] = [];
  const open = () => openSerialJournal(path, bus, (error) => failures.push(error));
  const scrap = (runId: string) =>
    bus.emit("flow:serial", {
      runId,
      serialId: `${runId}:1`,
      serialSeq: 1,
      station: "cut",
      flow: "line",
      lotId: "A1",
      lotSeq: 1,
      productCode: "A",
      productId: 1,
      disposition: "scrap",
      trueDimensionMm: 99,
      history: [{ station: "cut", disposition: "scrap", started: 0, finished: 3, handedOff: null }],
    });
  const close = open();
  scrap("first");
  close();
  scrap("detached");
  const restart = open();
  try {
    scrap("second");
    expect(failures).toHaveLength(0);
    expect(() => scrap("first")).toThrow("UNIQUE");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.message).toContain("UNIQUE");
    using db = new Database(path, { readonly: true });
    expect(
      db.query("SELECT sequence,runId,simulationSeconds FROM completions ORDER BY sequence").all(),
    ).toEqual([
      { sequence: 1, runId: "first", simulationSeconds: 3 },
      { sequence: 2, runId: "second", simulationSeconds: 3 },
    ]);
    expect(JSON.stringify(db.query("SELECT * FROM completions").all())).not.toContain(
      "trueDimensionMm",
    );
  } finally {
    restart();
  }
});

function firstRelease(db: Database) {
  const request = db
    .query<{ runId: string; requestedAt: string }, []>(
      "SELECT * FROM order_requests WHERE sequence = 1",
    )
    .get();
  expect(request).toMatchObject({
    flow: "detroit",
    lotSeq: 1,
    productCode: "DET-A",
    quantity: 2,
    orderId: null,
    acceptedAt: null,
  });
  if (!request) throw new Error("No request");
  return {
    version: 1,
    runId: request.runId,
    flow: "detroit",
    lotSeq: 1,
    productCode: "DET-A",
    quantity: 2,
    orderId: `DET-${request.runId}-1`,
    revision: "A1",
    material: "4140",
    plannedAt: request.requestedAt,
  };
}

test("a stopped source anchors the run on the first tick but cannot accept until restart", async () => {
  const release = join(home, "release.json");
  const engine = await detroit(release);
  const close = openSerialJournal(path, engine.bus, fail, release);
  try {
    const id = "acme-detroit-cnc-op10";
    engine.runtime.setMemberValue(id, "run_command", false);
    engine.scheduler.tick();
    using db = new Database(path, { readonly: true });
    const first = firstRelease(db);
    await Bun.write(release, JSON.stringify(first));
    engine.scheduler.tick();
    expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
    expect(db.query("SELECT acceptedAt FROM order_requests").all()).toEqual([{ acceptedAt: null }]);
    engine.runtime.setMemberValue(id, "run_command", true);
    engine.scheduler.tick();
    expect(db.query("SELECT orderId FROM order_requests").all()).toEqual([
      { orderId: first.orderId },
    ]);
    expect(engine.runtime.lines.flowLots("detroit")[0]?.created).toBeGreaterThan(0);
  } finally {
    close();
  }
});

for (const before of [true, false]) {
  test(`veto ${before ? "before" : "after"} journal leaves a retryable unaccepted lot`, async () => {
    const release = join(home, "release.json");
    const engine = await detroit(release);
    const veto = (lot: MiravoEvents["flow:lot"]) => lot.wait();
    if (before) engine.bus.on("flow:lot", veto);
    const close = openSerialJournal(path, engine.bus, fail, release);
    if (!before) engine.bus.on("flow:lot", veto);
    using clock = spyOn(performance, "now").mockReturnValue(0);
    try {
      engine.scheduler.tick();
      using db = new Database(path, { readonly: true });
      const first = firstRelease(db);
      await Bun.write(release, JSON.stringify(first));
      clock.mockReturnValue(1000);
      engine.scheduler.tick();
      expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
      expect(db.query("SELECT orderId FROM order_requests").all()).toEqual([{ orderId: null }]);
      engine.bus.off("flow:lot", veto);
      clock.mockReturnValue(2000);
      engine.scheduler.tick();
      expect(db.query("SELECT orderId FROM order_requests").all()).toEqual([
        { orderId: first.orderId },
      ]);
      expect(engine.runtime.lines.flowLots("detroit")[0]?.created).toBeGreaterThan(0);
    } finally {
      close();
    }
  });
}

test("a failed acceptance stops the journal without starting the lot", async () => {
  const failures: Error[] = [];
  const release = join(home, "release.json");
  const engine = await detroit(release);
  const close = openSerialJournal(path, engine.bus, (error) => failures.push(error), release);
  using clock = spyOn(performance, "now").mockReturnValue(0);
  try {
    engine.runtime.lines.reset();
    engine.scheduler.tick();
    using db = new Database(path);
    await Bun.write(release, JSON.stringify(firstRelease(db)));
    db.exec(
      "CREATE TRIGGER refuse BEFORE UPDATE ON order_requests BEGIN SELECT RAISE(IGNORE); END",
    );
    clock.mockReturnValue(1000);
    expect(() => engine.scheduler.tick()).toThrow("Order acceptance not recorded");
    expect(failures).toHaveLength(1);
    expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
    expect(db.query("SELECT acceptedAt,orderId FROM order_requests").all()).toEqual([
      { acceptedAt: null, orderId: null },
    ]);
  } finally {
    close();
  }
});

test("Detroit admits only the released lot, drains downstream and rejects replay across restarts", async () => {
  const release = join(home, "release.json");
  const engine = await detroit(release);
  const close = openSerialJournal(path, engine.bus, fail, release);
  using clock = spyOn(performance, "now").mockReturnValue(0);
  try {
    engine.runtime.lines.reset();
    engine.scheduler.tick();
    expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
    using db = new Database(path, { readonly: true });
    const first = firstRelease(db);
    const { orderId, runId } = first;
    let now = 0;
    const invalid = [
      { lotSeq: 2 },
      { orderId: `DET-${runId}-2` },
      { revision: "B1" },
      { material: 4140 },
      { quantity: 401 },
      { flow: "other" },
      { productCode: "DET-B" },
      { plannedAt: "2020-01-01T00:00:00.000Z" },
      { version: 2 },
      { other: true },
      { runId: crypto.randomUUID() },
    ];
    for (const text of [
      "{",
      JSON.stringify(first).padEnd(4097),
      ...invalid.map((patch) => JSON.stringify({ ...first, ...patch })),
    ]) {
      await Bun.write(release, text);
      now += 1000;
      clock.mockReturnValue(now);
      engine.scheduler.tick();
      expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
    }
    await Bun.write(release, JSON.stringify(first));
    engine.scheduler.tick();
    expect(engine.runtime.lines.flowLots("detroit")).toHaveLength(0);
    clock.mockReturnValue(now + 1000);
    engine.scheduler.tick();
    expect(db.query("SELECT orderId,acceptedAt FROM order_requests").all()).toEqual([
      { orderId, acceptedAt: expect.stringMatching(/Z$/) },
    ]);
    expect(engine.runtime.lines.flowLots("detroit")[0]?.created).toBeGreaterThan(0);
    const lines = engine.runtime.lines;
    const end = engine.scheduler.getSimulationTime() + 600;
    lines.step(600, end, []);
    expect(lines.flowLots("detroit").map((l) => l.created)).toEqual([2]);
    expect(
      db
        .query(
          "SELECT COUNT(*) n FROM completions WHERE disposition = 'scrap' OR station LIKE '%robot-pack'",
        )
        .get(),
    ).toEqual({ n: 2 });
    const second = db
      .query<{ requestedAt: string }, []>("SELECT * FROM order_requests WHERE sequence=2")
      .get();
    expect(second).toMatchObject({
      lotSeq: 2,
      productCode: "DET-B",
      orderId: null,
      acceptedAt: null,
    });
    await Bun.write(
      release,
      JSON.stringify({
        ...first,
        orderId: `DET-${runId}-2`,
        lotSeq: 2,
        productCode: "DET-B",
        material: "4340",
        revision: "B1",
        plannedAt: second?.requestedAt,
      }),
    );
    clock.mockReturnValue(now + 2000);
    lines.step(60, end + 60, []);
    expect(lines.flowLots("detroit")[1]).toMatchObject({ seq: 2, product: "DET-B" });
    await Bun.write(release, JSON.stringify(first));
    lines.reset();
    lines.step(60, end + 120, []);
    expect(lines.flowLots("detroit")).toHaveLength(0);
    expect(db.query("SELECT * FROM order_requests WHERE sequence=3").get()).toMatchObject({
      lotSeq: 1,
      runId: expect.not.stringMatching(runId),
      orderId: null,
    });
  } finally {
    close();
  }
});

test.each([0, 5000])("rollback separates runs past a receipt %i ms ahead", async (ahead) => {
  const release = join(home, "release.json");
  const engine = await detroit(release);
  const open = () => openSerialJournal(path, engine.bus, fail, release);
  let close = open();
  using clock = spyOn(performance, "now").mockReturnValue(0);
  try {
    engine.scheduler.tick();
    using db = new Database(path);
    const first = firstRelease(db);
    await Bun.write(release, JSON.stringify(first));
    setSystemTime(Date.parse(first.plannedAt) - 60000);
    clock.mockReturnValue(1000);
    engine.runtime.lines.step(600, engine.scheduler.getSimulationTime() + 600, []);
    expect(db.query("SELECT acceptedAt FROM order_requests WHERE sequence=1").get()).toEqual({
      acceptedAt: first.plannedAt,
    });
    expect(db.query("SELECT DISTINCT recordedAt FROM completions").all()).toEqual([
      { recordedAt: first.plannedAt },
    ]);
    close();
    const peak = Date.parse(first.plannedAt) + ahead;
    if (ahead) {
      const stamp = new Date(peak).toISOString();
      db.run("UPDATE completions SET recordedAt=? WHERE sequence=1", [stamp]);
    }
    close = open();
    engine.runtime.lines.reset();
    const runs = db.query(`SELECT runId, min(requestedAt) AS start
        FROM order_requests GROUP BY runId ORDER BY start`);
    expect(runs.all()).toEqual([
      { runId: first.runId, start: first.plannedAt },
      { runId: expect.not.stringMatching(first.runId), start: new Date(peak + 1).toISOString() },
    ]);
  } finally {
    setSystemTime();
    close();
  }
});

test("invalid storage fails startup with an operator remedy", async () => {
  await Bun.write(path, "not a database");
  expect(() => openSerialJournal(path, createEventBus(), () => {})).toThrow(
    "Check MIRAVO_SERIAL_JOURNAL",
  );
});
