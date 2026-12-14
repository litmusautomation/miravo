import { cpus, totalmem } from "node:os";
import { parseArgs } from "node:util";

interface Target {
  refId: string;
  rawSql: string;
  datasource: { uid: string };
}
interface Manifest {
  version: number;
  artifacts: { file: string; sha256: string; uid: string; panels: { refs: string[] }[] }[];
  queries: Target[];
  variables: { resolvedRun: Target };
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    smoke: { type: "boolean" },
    check: { type: "boolean" },
    "sensor-step": { type: "string", default: "1" },
  },
});
const stride = Number(values["sensor-step"]);
if (!Number.isInteger(stride) || stride < 1 || stride > 3600)
  throw Error("Set --sensor-step to 1–3600 seconds.");
const hours = values.smoke ? 1 : 720;
const passes = values.smoke ? 1 : 20;
const anchor = "2025-01-06T11:00:00.000Z";
const to = new Date(Date.parse(anchor) + hours * 3600000).toISOString();
const run = "synthetic-30d-benchmark";
const marker = Bun.env.BENCH_MARKER;
const container = `detroit-synthetic-${marker}`;
const root = `${import.meta.dir}/..`;
const report = (data: object) => console.log(JSON.stringify({ synthetic: true, ...data }));

async function command(cmd: string[], input = "") {
  const proc = Bun.spawn(cmd, {
    cwd: root,
    stdin: new Blob([input]),
    stdout: "pipe",
    stderr: "inherit",
  });
  const out = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0)
    throw Error(`${cmd[0]} failed. Check errors above. Last output: ${out.slice(-400)}`);
  return out;
}

async function psql(user: "detroit_owner" | "acme_reader", sql: string, ...params: string[]) {
  if (!marker || !/^[a-f0-9-]{36}$/.test(marker))
    throw Error("Run bash scripts/benchmark.sh to create a disposable database.");
  return command(
    [
      "docker",
      "exec",
      "-i",
      container,
      "psql",
      "-XqAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      user,
      "-d",
      "acme",
      ...params.flatMap((v) => ["-v", v]),
    ],
    sql,
  );
}

function expand(target: Target, from: string) {
  const sql = target.rawSql
    .replaceAll("$__timeFrom()", `'${from}'`)
    .replaceAll("$__timeTo()", `'${to}'`);
  if (
    target.datasource.uid !== "plant-events" ||
    /\$[\w${]|^\s*\\/m.test(sql) ||
    !/^\s*(WITH|SELECT)\b/i.test(sql)
  ) {
    throw Error(`Check datasource, macros and SQL in ${target.refId}.`);
  }
  return { ref: target.refId, sql };
}

async function workload(from: string) {
  const manifest: Manifest = JSON.parse(
    await command([
      process.execPath,
      "scripts/panels.ts",
      "--check",
      "--run",
      run,
      "--resolved-run",
      run,
      "--from",
      from,
      "--to",
      to,
    ]),
  );
  const targets = new Map(manifest.queries.map((q) => [q.refId, q]));
  if (
    manifest.version !== 1 ||
    manifest.artifacts.length !== 8 ||
    targets.size !== manifest.queries.length
  ) {
    throw Error("Check panels.ts output: expected eight dashboards and unique query IDs.");
  }
  const dashboards = [];
  for (const { file, uid, sha256, panels } of manifest.artifacts) {
    const { refresh } = await Bun.file(`${root}/grafana/dashboards/${file}`).json();
    if (!/^\d+s$/.test(refresh)) throw Error(`Check refresh interval in ${file}.`);
    const queries = panels
      .flatMap(({ refs }) => refs)
      .map((ref) => {
        const target = targets.get(ref);
        if (!target) throw Error(`Check missing or repeated target ${ref}.`);
        targets.delete(ref);
        return expand(target, from);
      });
    if (!queries.length) throw Error(`No targets for ${uid}. Check the generated dashboard.`);
    queries.unshift(expand(manifest.variables.resolvedRun, from));
    dashboards.push({ uid, sha256, refreshSeconds: Number.parseInt(refresh, 10), queries });
  }
  if (targets.size) throw Error(`Check orphan targets: ${[...targets.keys()]}.`);
  return { from, dashboards };
}

const reader = "BEGIN READ ONLY; SET LOCAL statement_timeout='120s'; SET LOCAL TIME ZONE 'UTC';";
type Dashboard = Awaited<ReturnType<typeof workload>>["dashboards"][number];
async function refresh({ uid, queries }: Dashboard) {
  const batch = queries
    .map(({ ref, sql }) => `\\echo ${ref}\n${sql}\n\\g /dev/null\n\\echo rows=:ROW_COUNT`)
    .join("\n");
  const out = await psql(
    "acme_reader",
    `${reader}\n\\timing on\n${batch}\n\\timing off\nCOMMIT;\n`,
  );
  const lines = out.trim().split("\n");
  const results = queries.map(({ ref }) => {
    const id = lines.shift();
    const ms = lines.shift()?.match(/^Time: (\d+(?:\.\d+)?) ms/);
    const rows = lines.shift()?.match(/^rows=(\d+)$/);
    if (id !== ref || !ms || !rows)
      throw Error(`Check ${uid} / ${ref} psql timing: ${out.slice(0, 400)}`);
    return { ref, ms: Number(ms[1]), rows: Number(rows[1]) };
  });
  if (lines.length) throw Error(`Unexpected psql output for ${uid}. Check the query batch.`);
  return {
    ms: results.reduce((sum, q) => sum + q.ms, 0),
    rows: results.reduce((sum, q) => sum + q.rows, 0),
    results,
  };
}

function p95(samples: number[]) {
  const result = samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1];
  if (result === undefined) throw Error("No warm samples. Check the pass count.");
  return result;
}

async function resetBuffers() {
  const identity = await command([
    "docker",
    "container",
    "inspect",
    "-f",
    '{{.Id}} {{index .Config.Labels "detroit.synthetic"}} {{.HostConfig.NetworkMode}}',
    container,
  ]);
  const [id, label, network] = identity.trim().split(" ");
  if (!id || !marker || label !== marker || network !== "none")
    throw Error("Refusing to restart an unverified container. Run benchmark.sh again.");
  const started = () => psql("acme_reader", `${reader} SELECT pg_postmaster_start_time(); COMMIT;`);
  const before = await started();
  await command(["docker", "restart", "-t", "60", id]);
  await command([
    "docker",
    "exec",
    id,
    "sh",
    "-ec",
    `
    for i in $(seq 45); do
      if pg_isready -h localhost -U acme_reader -d acme >/dev/null; then exit 0; fi
      sleep 1
    done
    echo 'PostgreSQL did not restart. Check Docker resources.' >&2
    exit 1`,
  ]);
  const after = await started();
  if (!after.trim() || before === after)
    throw Error("PostgreSQL did not restart. Discard this benchmark.");
  return after.trim();
}

async function measure(dashboard: Dashboard, from: string) {
  const { uid, sha256, refreshSeconds, queries } = dashboard;
  const postgresStartedAt = await resetBuffers();
  const cold = await refresh(dashboard);
  report({ uid, from, sha256, postgresStartedAt, cold });
  const warm: Awaited<ReturnType<typeof refresh>>[] = [];
  for (let i = 0; i < passes; i++) warm.push(await refresh(dashboard));
  const samples = warm.map((w) => w.ms);
  const p95Ms = p95(samples);
  report({
    uid,
    from,
    refreshSeconds,
    queriesPerRefresh: queries.length,
    queriesPerMinute: (queries.length * 60) / refreshSeconds,
    warmMs: samples,
    rowsPerRefresh: warm.map((w) => w.rows),
    p95Ms,
    below2s: passes === 20 && stride === 1 ? p95Ms < 2000 : null,
    targets: queries.map(({ ref }, i) => {
      const stats = warm.map((w) => {
        const result = w.results[i];
        if (!result) throw Error(`Missing timing for ${ref}. Check the generated query list.`);
        return result;
      });
      const rows = stats.map((q) => q.rows);
      return {
        ref,
        minRows: Math.min(...rows),
        maxRows: Math.max(...rows),
        p95Ms: p95(stats.map((q) => q.ms)),
      };
    }),
  });
}

const windows = [];
for (const from of new Set([anchor, new Date(Date.parse(to) - 3600000).toISOString()]))
  windows.push(await workload(from));
report({
  checkOnly: !!values.check,
  run,
  anchor,
  to,
  hours,
  passes,
  sensorAndAnomalyStepSeconds: stride,
  kpiStepSeconds: { lineAndEnergy: 15, health: 10, predictive: 30 },
  image: Bun.env.BENCH_IMAGE,
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  hostBytes: totalmem(),
  bun: Bun.version,
  commit: (await command(["git", "rev-parse", "HEAD"])).trim(),
  methodology:
    "Cold PostgreSQL shared buffers after a verified restart per dashboard/range. OS page cache retained; restart time excluded. Sum of sequential psql wall ms including result transfer, not browser latency. Resolved run plus all panel targets; excludes page-only run list. Nearest-rank warm p95. Synthetic loads, no audit backfill or live qualification.",
  ranges: windows.map(({ from, dashboards }) => ({
    from,
    dashboards: dashboards.length,
    queries: dashboards.reduce((sum, d) => sum + d.queries.length, 0),
  })),
});
if (!values.check) {
  const fixture = await psql(
    "detroit_owner",
    await Bun.file(`${import.meta.dir}/benchmark.sql`).text(),
    `marker=${marker}`,
    `anchor=${anchor}`,
    `hours=${hours}`,
    `stride=${stride}`,
    `run=${run}`,
  );
  const summary = fixture.split("\n").find((line) => line.startsWith("fixture="));
  if (!summary) throw Error("Check the synthetic fixture: missing load counts.");
  const loaded = JSON.parse(summary.slice(8));
  report({ loaded });
  if (loaded.orders !== hours || loaded.incompleteOrders !== 0)
    throw Error("Check fixture order reconciliation.");
  for (const { from } of windows) {
    const args = `'${run}','${from}','${to}','All'`;
    const coverage = await psql(
      "acme_reader",
      `${reader}
      SELECT json_build_object('period',row_to_json(p),'shifts',(SELECT count(*) FROM ops_shifts(${args})),
        'routes',(SELECT json_object_agg(asset,quality) FROM ops_routes(${args}))) FROM ops_period(${args}) p;
      COMMIT;`,
    );
    const evidence = JSON.parse(coverage);
    report({ from, coverage: evidence });
    const { period, shifts, routes } = evidence;
    if (
      period.state !== "observed" ||
      period.energy_coverage !== "complete" ||
      ![period.availability, period.performance, period.quality, period.oee].every(
        Number.isFinite,
      ) ||
      period.started !== period.target_parts ||
      period.good + period.scrap !== period.started ||
      shifts !== (from === anchor && hours === 720 ? 90 : 1) ||
      routes["genset-001"] !== "missing" ||
      Object.keys(routes).length !== 11 ||
      Object.values(routes).filter((quality) => quality === "recent").length !== 10
    )
      throw Error(
        `Incomplete synthetic coverage from ${from}. Check fixture readings, shifts and receipts.`,
      );
  }
  for (const { from, dashboards } of windows) {
    for (const dashboard of dashboards) await measure(dashboard, from);
  }
}
