import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { energy } from "./views/energy.ts";
import { edge, incidents } from "./views/evidence.ts";
import { executive } from "./views/executive.ts";
import { maintenance } from "./views/maintenance.ts";
import {
  datasource,
  defaults,
  resolvedRunQuery,
  resolveRun,
  runOptions,
  shifts,
  sqlString,
  type Variable,
} from "./views/model.ts";
import type { panel } from "./views/panels.ts";
import { floor, production } from "./views/production.ts";
import { quality } from "./views/quality.ts";

const output = join(import.meta.dir, "../grafana/dashboards");
const dashboards = [floor, production, maintenance, energy, quality, incidents, executive, edge];
type Query = ReturnType<typeof panel>["panel"]["targets"][number] & {
  intervalMs: number;
  maxDataPoints: number;
};
const usage =
  "bun scripts/panels.ts [--check [--run ID --resolved-run ID --shift NAME --asset ID --serial ID --from TIME --to TIME]]";

function render(model: (typeof dashboards)[number]["model"]) {
  const json = JSON.stringify(model, null, 2).replace(
    /^( +"[^"\n]+": )\[\n((?: +(?:"(?:[^"\\]|\\.)*"|\d+),?\n)+) +\]/gm,
    (expanded, key: string, items: string) => {
      const inline = `${key}[${items.trim().split(/\n +/).join(" ")}]`;
      return inline.length < 100 ? inline : expanded;
    },
  );
  return `${json}\n`;
}

if (import.meta.path === Bun.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      check: { type: "boolean" },
      run: { type: "string" },
      "resolved-run": { type: "string" },
      shift: { type: "string" },
      asset: { type: "string" },
      serial: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
    },
  });
  const { check, run, shift, asset, serial, from = "now-1h", to = "now" } = values;
  if (!check && Object.keys(values).length > 0) throw new Error(`Run ${usage}.`);
  if (shift !== undefined && !shifts.some((name) => name === shift)) {
    throw new Error(`Select --shift ${shifts.join(", ")}.`);
  }
  const bindings = {
    run: run ?? defaults.run,
    shift: shift ?? defaults.shift,
    asset: asset ?? defaults.asset,
    serial: serial ?? defaults.serial,
  };
  const resolved = values["resolved-run"];
  const runExpression = resolveRun(sqlString(bindings.run), "$__timeTo()::timestamptz");
  const expected = new Set(dashboards.map(({ file }) => file));
  if (existsSync(output)) {
    for (const file of new Bun.Glob("**/*.json").scanSync({ cwd: output, dot: true })) {
      if (!expected.has(file))
        throw new Error(`Move unexpected dashboard ${file} out of ${output}.`);
    }
  }
  const artifacts = [];
  const queries: Query[] = [];
  for (const { file, model } of dashboards) {
    const path = join(output, file);
    const json = render(model);
    if (!check) {
      await Bun.write(path, json);
      continue;
    }
    const generated = Bun.file(path);
    if (!(await generated.exists()) || (await generated.text()) !== json) {
      throw new Error(`${file} is missing or stale. Regenerate with bun scripts/panels.ts.`);
    }
    const panels = model.panels.flatMap((panel) => {
      if (!("targets" in panel)) return [];
      const refs = panel.targets.map((target) => {
        const refId = `${model.uid}-${panel.id}${target.refId}`;
        // /api/ds/query expands backend macros; Grafana interpolates template variables in the browser.
        const rawSql = target.rawSql.replace(
          /\$\{(run|shift|asset|serial|resolved_run):sqlstring\}/g,
          (_, key: Variable | "resolved_run") =>
            key === "resolved_run"
              ? resolved === undefined
                ? runExpression
                : sqlString(resolved)
              : sqlString(bindings[key]),
        );
        queries.push({
          ...target,
          refId,
          rawSql,
          intervalMs: 30000,
          maxDataPoints: panel.maxDataPoints,
        });
        return refId;
      });
      return [{ id: panel.id, title: panel.title, refs }];
    });
    artifacts.push({ file, uid: model.uid, sha256: Bun.SHA256.hash(json, "hex"), panels });
  }
  if (check) {
    console.log(
      JSON.stringify({
        version: 1,
        from,
        to,
        bindings: { ...bindings, resolved_run: resolved ?? null },
        artifacts,
        queries,
        variables: {
          run: {
            datasource,
            refId: "run-options",
            editorMode: "code",
            format: "table",
            rawQuery: true,
            rawSql: runOptions(),
          },
          resolvedRun: {
            datasource,
            refId: "resolved-run",
            editorMode: "code",
            format: "table",
            rawQuery: true,
            rawSql: resolvedRunQuery.replace(/\$\{run:sqlstring\}/g, () => sqlString(bindings.run)),
          },
          shift: shifts,
        },
      }),
    );
  }
}
