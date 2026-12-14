import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog, createEngine, createEventBus, type MiravoEvents } from "@miravo/core";
import { openSerialJournal } from "./serial-journal.ts";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

let home: string;
let path: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "miravo-journal-"));
  path = join(home, "journal", "serial.sqlite");
});
afterEach(async () => rm(home, { recursive: true, force: true }));

test("new journal files are private even in an existing directory", async () => {
  const file = join(home, "serial.sqlite");
  const close = openSerialJournal(file, createEventBus(), (error) => {
    throw error;
  });
  close();
  expect((await stat(file)).mode & 0o777).toBe(0o600);
});

test("accelerated Detroit replays every station outcome in emission order without physical truth", async () => {
  const catalog = new ContentCatalog({ cwd: import.meta.dir, miravoHome: home });
  const engine = createEngine({
    factoryName: "journal",
    seed: 42,
    timeMultiplier: 60,
    persistence: { enabled: false },
  });
  engine.setTemplateLoader(
    createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
  );
  const templatePath = resolve(
    import.meta.dir,
    "../../../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
  );
  const result = await engine.execute({ type: "loadTemplate", templatePath });
  expect(result.success).toBe(true);
  const events: MiravoEvents["flow:serial"][] = [];
  engine.bus.on("flow:serial", (event) => events.push(event));
  const close = openSerialJournal(path, engine.bus, (error) => {
    throw error;
  });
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

test("invalid storage fails startup with an operator remedy", async () => {
  await Bun.write(path, "not a database");
  expect(() => openSerialJournal(path, createEventBus(), () => {})).toThrow(
    "Check MIRAVO_SERIAL_JOURNAL",
  );
});
