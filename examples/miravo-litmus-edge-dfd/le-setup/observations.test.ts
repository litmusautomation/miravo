import { expect, test } from "bun:test";
import { join } from "node:path";
import { getAssetDetails } from "../../../packages/core/src/engine-introspection.ts";
import { bootTemplate } from "../../../tests/validation/template-stack.ts";
import { verifyEdgeHistory, verifyPlantProgress } from "./observations.ts";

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
