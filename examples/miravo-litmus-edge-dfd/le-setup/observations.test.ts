import { expect, test } from "bun:test";
import { join } from "node:path";
import { SQL } from "bun";
import { getAssetDetails } from "../../../packages/core/src/engine-introspection.ts";
import { bootTemplate } from "../../../tests/validation/template-stack.ts";
import {
  edgeHistoryQuery,
  verifyEdgeHistory,
  verifyPlantProgress,
  verifyPostgresHistory,
} from "./observations.ts";

test("bundled readiness needs usable sensor and KPI deliveries after activation, not a non-null OEE ratio", async () => {
  await using db = new SQL("sqlite://:memory:");
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const verify = () => verifyPostgresHistory(db, now - 10000, now);
  await db`CREATE TABLE sensor_history (time text, tag text, value real)`;
  for (const tag of [
    "bearing_temp",
    "vibration_x",
    "vibration_y",
    "vibration_z",
    "header_pressure",
    "discharge_flow",
    "motor_current",
    "supply_temp",
    "supply_target",
  ]) {
    await db`INSERT INTO sensor_history VALUES (${iso(-5000)}, ${tag}, 0)`;
  }
  await db`CREATE TABLE kpi_line1_oee (time text, good_parts real, line_oee real)`;
  await db`CREATE TABLE kpi_energy (time text, kw_plant real)`;
  await db`CREATE TABLE kpi_asset_health (time text, health_min real)`;
  await db`CREATE TABLE kpi_predictive (time text, cnc_op10_vibration_rms real, cnc_op20_vibration_rms real)`;
  await db`CREATE TABLE kpi_anomaly (time text, value real)`;
  await db`INSERT INTO kpi_line1_oee VALUES (${iso(-5000)}, 0, NULL)`;
  await db`INSERT INTO kpi_energy VALUES (${iso(-5000)}, 0)`;
  await db`INSERT INTO kpi_predictive VALUES (${iso(-5000)}, NULL, 1)`;
  await db`INSERT INTO kpi_anomaly VALUES (${iso(-5000)}, 2)`;
  await db`INSERT INTO kpi_asset_health VALUES (${iso(-10000)}, 90), (${iso(1000)}, 80), (${iso(-1000)}, NULL)`;
  await expect(verify()).rejects.toThrow("asset_health");
  await db`INSERT INTO kpi_asset_health VALUES (${iso(-1000)}, 95)`;
  await verify();
  await db`UPDATE sensor_history SET time = ${iso(-120000)} WHERE tag = 'supply_target'`;
  await expect(verifyPostgresHistory(db, now - 180000, now)).rejects.toThrow("supply_target");
});

const routes = [
  ["opcua", "cnc-op10", "bearing_temp"],
  ["modbus", "compressor-001", "header_pressure"],
  ["s7", "press-op40", "system_pressure"],
  ["mqtt", "pump-coolant", "flow_rate"],
] as const;

test("activation requires changing good Detroit values and publishing adapters in the same interval", async () => {
  const plant = await bootTemplate(
    join(import.meta.dir, "../miravo/acme-detroit/acme-detroit.miravo.yaml"),
    { seed: 20261015, timeMultiplier: 1 },
  );
  function sample(tickCount: number) {
    return {
      state: { availableAdapters: routes.map(([name]) => ({ name, enabled: true })) },
      metrics: {
        core: { state: "running", tickCount },
        adapters: routes.map(([name]) => ({
          name,
          metrics: { connected: true, messagesPublished: tickCount },
        })),
      },
      assetDetails: getAssetDetails(plant.graph, plant.runtime).map((asset) => ({
        ...asset,
        id: `acme-detroit-${asset.id}`,
      })),
    };
  }
  plant.scheduler.tick();
  const before = sample(1);
  plant.scheduler.tick();
  plant.scheduler.tick();
  const after = sample(3);
  verifyPlantProgress(before, after);
  for (const [index, [protocol, asset]] of routes.entries()) {
    const disabled = structuredClone(after);
    disabled.state.availableAdapters[index].enabled = false;
    expect(() => verifyPlantProgress(before, disabled)).toThrow(`Enable ${protocol}`);
    const missing = structuredClone(after);
    missing.metrics.adapters.splice(index, 1);
    expect(() => verifyPlantProgress(before, missing)).toThrow(`${protocol} connectivity`);
    const stale = structuredClone(after);
    stale.metrics.adapters[index].metrics.messagesPublished = 1;
    expect(() => verifyPlantProgress(before, stale)).toThrow(`No new ${protocol}`);
    const bad = structuredClone(after);
    for (const member of bad.assetDetails.find((item) => item.id === `acme-detroit-${asset}`)
      ?.members ?? [])
      member.quality = "bad";
    expect(() => verifyPlantProgress(before, bad)).toThrow(`good-quality ${protocol}`);
  }
  expect(() =>
    verifyPlantProgress(before, { ...after, assetDetails: before.assetDetails }),
  ).toThrow("No changing");
});

test("Edge reads successful numeric samples and the MQTT pump's string field", () => {
  const statements = edgeHistoryQuery(100000).split(";");
  expect(statements).toHaveLength(routes.length);
  for (const [protocol, asset] of routes) {
    const query = statements.find((sql) => sql.includes(asset.replaceAll("-", "_")));
    expect(query).toContain(
      protocol === "mqtt" ? 'SELECT "value_str" AS "value" FROM' : 'SELECT "value" FROM',
    );
    expect(query).toContain('time > 100000ms AND "success" = 1');
  }
});

test("Edge history requires two changing post-activation points on each routed series, not cached values", () => {
  const since = 100000;
  const now = since + 40000;
  const results = routes.map(([, asset, tag]) => ({
    series: [
      {
        name: `acme_detroit_${asset.replaceAll("-", "_")}.${tag}`,
        tags: { tag },
        columns: ["time", "value"],
        values: [
          [now, "1.2"],
          [now - 2000, "1.1"],
        ],
      },
    ],
  }));
  verifyEdgeHistory({ results }, since, now);
  for (const [index, [protocol]] of routes.entries()) {
    const stream = results[index].series[0];
    function withStream(values: unknown[][], tag: string = stream.tags.tag) {
      return {
        results: results.map((result, i) =>
          i === index ? { series: [{ ...stream, tags: { tag }, values }] } : result,
        ),
      };
    }
    for (const values of [
      [],
      [
        [now, 1],
        [now, 2],
      ],
      [
        [now, 1],
        [now - 2000, 1],
      ],
      [
        [now, 1],
        [now - 1000, null],
      ],
      [
        [since - 100, 1],
        [since, 2],
      ],
      [
        [since + 1, 1],
        [since + 2, 2],
      ],
      [
        [now + 1, 1],
        [now + 2, 2],
      ],
    ]) {
      expect(() => verifyEdgeHistory(withStream(values), since, now)).toThrow(
        `changing ${protocol}`,
      );
    }
    expect(() => verifyEdgeHistory(withStream(stream.values, "unrelated"), since, now)).toThrow(
      `changing ${protocol}`,
    );
  }
});
