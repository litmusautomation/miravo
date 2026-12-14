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
  artifacts: { file: string; uid: string; sha256: string; panels: { refs: string[] }[] }[];
  variables: { resolvedRun: { rawSql: string } };
}

interface Dashboard {
  uid: string;
  tags: string[];
  links: { type: string; tags: string[]; includeVars: boolean; keepTime: boolean }[];
  panels: {
    links?: { url: string }[];
    targets?: { datasource: { uid: string }; rawSql: string }[];
    fieldConfig?: {
      overrides: { properties: { id: string; value: unknown }[] }[];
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
    expect(dashboard.links).toContainEqual(
      expect.objectContaining({
        type: "dashboards",
        tags: ["detroit-simulation"],
        includeVars: true,
        keepTime: true,
      }),
    );
    expect(dashboard.tags).toContain("detroit-simulation");
    expect(dashboard.panels.filter(({ targets }) => targets?.length).length).toBeGreaterThan(0);
    for (const panel of dashboard.panels) {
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
          expect(value).toMatch(/^(\*|[a-z0-9-]+|\$\{[^}]+:percentencode\})$/);
          if (value === `\${__value.raw:percentencode}`) drills.add(key);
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
