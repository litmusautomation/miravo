import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

type Engine = ReturnType<typeof createEngine>;

/** Folds tick deltas the way delta-driven adapters (MQTT, OPC UA) see member state, after a cold-start graph seed. */
function watchAdapterView(engine: Engine) {
  const view = new Map<string, { value: unknown; quality: string }>();
  const duplicates: string[] = [];
  engine.bus.on("tick:complete", (evt) => {
    if (view.size === 0)
      for (const [id, node] of evt.graph.assets)
        for (const [name, m] of node.members)
          view.set(`${id}/${name}`, { value: m.value, quality: m.quality });
    const inTick = new Set<string>();
    for (const m of evt.delta.memberChanged) {
      const key = `${m.assetId}/${m.memberName}`;
      if (inTick.has(key)) duplicates.push(`tick ${evt.tick}: ${key}`);
      inTick.add(key);
      view.set(key, { value: m.value, quality: m.quality });
    }
  });
  return { view, duplicates };
}

function divergences(engine: Engine, view: ReturnType<typeof watchAdapterView>["view"]) {
  const out: string[] = [];
  for (const [id, node] of engine.runtime.getAssets()) {
    for (const [name, live] of node.members) {
      const seen = view.get(`${id}/${name}`);
      if (seen?.value !== live.value || seen?.quality !== live.quality)
        out.push(`${id}/${name}: api=${String(live.value)} adapter=${String(seen?.value)}`);
    }
  }
  return out;
}

const SPEEDS = [1, 10];

describe("every built-in template: adapters see the live values after out-of-band changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "miravo-parity-"));
  const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
  const bundles = await buildRuntimeTemplateBundleMap(catalog);
  const loader = createRuntimeTemplateLoader(bundles);
  const builtins = [...bundles.values()];

  test("templates were discovered", () => {
    expect(builtins.length).toBeGreaterThanOrEqual(6);
  });

  for (const bundle of builtins) {
    for (const speed of SPEEDS) {
      test(`${bundle.id} at ${speed}x`, async () => {
        const engine = createEngine({
          factoryName: "parity",
          seed: 42,
          timeMultiplier: speed,
          persistence: { enabled: false },
        });
        engine.setTemplateLoader(loader);
        const loaded = await engine.execute({ type: "loadTemplate", templatePath: bundle.id });
        expect(loaded.success).toBe(true);
        const { view, duplicates } = watchAdapterView(engine);
        const tick = (n: number) => {
          for (let i = 0; i < n; i++) engine.scheduler.tick();
        };
        const settle = (label: string) => {
          tick(1);
          expect(divergences(engine, view), label).toEqual([]);
        };

        tick(5);
        expect(divergences(engine, view), "after warm-up").toEqual([]);

        const injected: Array<[string, string]> = [];
        for (const [id, node] of engine.runtime.getAssets()) {
          const fault = engine.runtime.getModel(node.assetType)?.faults?.[0];
          if (!fault) continue;
          engine.runtime.triggerFault(id, fault.name);
          engine.scheduler.reconcileAsset(id);
          injected.push([id, fault.name]);
        }
        settle("after inject");
        tick(3);
        expect(divergences(engine, view), "while faulted").toEqual([]);
        for (const [id, fault] of injected) {
          engine.runtime.clearFault(id, fault);
          engine.scheduler.reconcileAsset(id);
        }
        settle("after clear");

        let writes = 0;
        for (const [id, node] of engine.runtime.getAssets()) {
          for (const name of node.memberDefs.keys()) {
            const live = node.members.get(name)?.value;
            if (typeof live === "boolean" && engine.runtime.setMemberValue(id, name, !live)) {
              engine.scheduler.reconcileAsset(id);
              writes++;
            }
          }
          engine.runtime.maintainAsset(id, { reason: "scheduled" });
        }
        settle("after writes and maintenance");
        if (bundle.id === "smart-factory") expect(writes).toBeGreaterThan(0);
        tick(5);
        expect(divergences(engine, view), "steady state").toEqual([]);
        expect(duplicates).toEqual([]);
      });
    }
  }

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });
});
