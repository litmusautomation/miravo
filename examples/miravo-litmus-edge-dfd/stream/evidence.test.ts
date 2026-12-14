import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function capture() {
  const root = mkdtempSync(join(tmpdir(), "detroit-stream-"));
  roots.push(root);
  const rows = [100, 200, 300, 400].map((started_ms) =>
    JSON.stringify({
      event_id: String(started_ms),
      status: "open",
      started_ms,
      ended_ms: 0,
      duration_s: null,
      site: "Detroit",
      area: "Production",
      line: "Line-1",
      station: "press",
      category: "stop",
      reason: "air",
    }),
  );
  writeFileSync(
    `${root}/events`,
    `${rows.map((value, offset) => JSON.stringify({ partition: 0, offset, value })).join("\n")}\n`,
  );
  writeFileSync(`${root}/sql`, `${rows.join("\n")}\n`);
  writeFileSync(`${root}/sleep`, "#!/bin/sh\nexit 0\n");
  writeFileSync(
    `${root}/docker`,
    `#!/bin/sh
set -eu
cd "$FIXTURE"
case "$*" in
  *'topic consume '*' --pretty-print=false '*)
    if [ -f quiet ]; then
      while [ "$1" != redpanda ]; do shift; done
      shift
      [ "$1" = timeout ] && [ "$2" = -k ] && [ "$3" -gt 0 ] && [ $(( $3 + $4 )) -lt 75 ] || exit 1
      exec timeout -k 1 0.1 sh -c 'echo $$ > member; while [ ! -f delivery ]; do /bin/sleep 0.01; done; touch advanced'
    fi;;
  *'topic consume '*) exit 1;;
esac
case "$*" in
  *clock_timestamp*) echo "$CLOCK";;
  *' -U acme_reader '*ops_runs*) echo "$RUN";;
  *downtime_events*) for query do :; done; echo "$query" > query; head -n "$ROWS" sql;;
  *'topic describe'*) echo "0 1 0 [1] 0 $HIGH";;
  *'group describe'*)
    [ "$COMMIT" != fail ] || exit 1
    echo 'TOPIC PARTITION CURRENT-OFFSET LOG-START-OFFSET LOG-END-OFFSET LAG'
    echo "det01.incidents.v1 0 $COMMIT 0 $HIGH 0";;
  *' -o start '*) for count do :; done; head -n "$count" events;;
  *' -g det01-audit '*)
    if [ -f consumed ]; then
      echo resumed >> consumed
      tail -n +3 events
      [ "$COMMIT" != interrupted ]
    else
      touch consumed
      head -n 2 events
    fi;;
  *) exit 2;;
esac
`,
  );
  for (const command of ["sleep", "docker"]) chmodSync(`${root}/${command}`, 0o700);
  const bounds = { runId: "one", runStart: 50, runEnd: null };
  function run(step: string, high: number, commit = "4", sqlRows = 3, scope: unknown = bounds) {
    const result = Bun.spawnSync(["sh", "stream/evidence.sh", step], {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...Bun.env,
        PATH: `${root}:${Bun.env.PATH}`,
        STREAM_EVIDENCE: `${root}/capture`,
        FIXTURE: root,
        RUN: JSON.stringify(scope),
        HIGH: String(high),
        COMMIT: commit,
        ROWS: String(sqlRows),
        CLOCK: step === "begin" ? "100" : "400",
      },
    });
    return result.exitCode === 0 ? result.stdout.toString().trim() : `failed: ${result.stderr}`;
  }
  expect(run("begin", 0)).toBe("");
  return { root, run, bounds };
}

test("limits the group read inside the broker before the transport deadline", async () => {
  const { root, run } = capture();
  writeFileSync(`${root}/quiet`, "");
  expect(run("pause", 0)).toContain("timed out");
  const member = Number(readFileSync(`${root}/member`, "utf8"));
  expect(() => process.kill(member, 0)).toThrow();
  writeFileSync(`${root}/delivery`, "");
  await Bun.sleep(40);
  expect(await Bun.file(`${root}/advanced`).exists()).toBe(false);
});

test("requires the first commit and actual growth after the consumer exits", () => {
  const { run } = capture();
  expect(run("pause", 3, "1")).toContain("Expected committed offset 2");
  expect(run("verify", 4)).toContain("Complete pause first");
  const second = capture();
  expect(second.run("pause", 3, "2")).toContain("Consumer stopped");
  expect(second.run("verify", 3)).toContain("No delivery during pause");
});

for (const failure of ["interrupted", "fail", "3"]) {
  test(`never reuses output after failed resume or commit (${failure})`, () => {
    const { run } = capture();
    expect(run("pause", 2, "2")).toContain("Consumer stopped");
    expect(run("verify", 4, failure)).toStartWith("failed:");
    expect(run("verify", 5)).toContain("Interrupted group capture");
  });
}

test("rejects unresolved, reassigned and interrupted runs even with matching transitions", () => {
  const { run, bounds } = capture();
  expect(run("pause", 2, "2")).toContain("Consumer stopped");
  for (const change of [{ runId: null }, { runId: "two" }, { runEnd: 350 }]) {
    expect(run("verify", 4, "4", 3, { ...bounds, ...change })).toMatch(/^failed: .*run/s);
  }
});

test("SQL retry keeps the committed prefix and UTC bounds despite ongoing delivery", () => {
  const { root, run, bounds } = capture();
  expect(run("pause", 2, "2")).toContain("Consumer stopped");
  expect(run("verify", 4, "4", 2)).toContain("SQL mismatch");
  expect(JSON.parse(run("verify", 5))).toEqual({
    ...bounds,
    from: 100,
    to: 400,
    stopped: 2,
    first: 2,
    resumed: 2,
    replayed: 4,
    matched: 3,
  });
  expect(readFileSync(`${root}/consumed`, "utf8")).toBe("resumed\n");
  expect(run("verify", 6)).not.toStartWith("failed:");
  expect(run("verify", 7)).toContain("Three checks exhausted");
});

test("SQL includes late low IDs, closes crossing the start and duplicates straddling the boundary", () => {
  const { root, run } = capture();
  run("pause", 2, "2");
  expect(run("verify", 4)).not.toStartWith("failed:");
  const query = readFileSync(`${root}/query`, "utf8")
    .split(";")[1]
    .replace("json_build_object", "json_object");
  using db = new Database(":memory:");
  db.run(`CREATE TABLE downtime_events(id, event_id, status, started_ms, ended_ms, station, category, reason);
    INSERT INTO downtime_events VALUES (8,'before','open',99,null,'','',''),(9,'after','open',400,null,'','',''),
      (1,'late','closed',30,100,'','',''),(10,'duplicate','open',100,null,'','',''),(2,'duplicate','open',99,null,'','','');
    ALTER TABLE downtime_events ADD COLUMN duration_s;
    ALTER TABLE downtime_events ADD COLUMN site;
    ALTER TABLE downtime_events ADD COLUMN area;
    ALTER TABLE downtime_events ADD COLUMN line;`);
  const ids = db
    .query(query)
    .values()
    .map(([row]) => JSON.parse(String(row)).event_id);
  expect(ids.sort()).toEqual(["duplicate", "duplicate", "late"]);
});
