import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { ContentCatalog, createEngine } from "@miravo/core";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

interface PlantView {
  template: string;
  kpis: (
    | { kind: "member"; asset: string; member: string }
    | { kind: "line"; line: string }
    | { kind: "running" | "faults" }
  )[];
  labels: Record<string, string>;
  symbols: Record<string, unknown>;
  inspector: Record<string, { trends?: string[]; controls: string[] }>;
}

test.each(["smart-factory", "water-treatment"])(
  "%s plant kit example resolves live readings and equipment",
  async (id) => {
    const path = resolve(import.meta.dir, `../../../../../skills/miravo/examples/${id}.html`);
    const script = (await Bun.file(path).text()).match(/<script>([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error(`Missing plant kit config in ${path}`);
    const view: PlantView = runInNewContext(script, {
      document: { getElementById: () => null },
      MiravoPlant: { mount: (_element: unknown, config: PlantView) => config },
    });
    const catalog = new ContentCatalog({ cwd: import.meta.dir, miravoHome: import.meta.dir });
    const engine = createEngine({ factoryName: "kit", seed: 42, persistence: { enabled: false } });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    expect((await engine.execute({ type: "loadTemplate", templatePath: id })).success).toBe(true);
    engine.scheduler.tick();
    const { assets, lines } = engine.getState();
    const details = engine.getAssetDetails();
    expect(view.template).toBe(id);
    for (const kpi of view.kpis) {
      if (kpi.kind === "member") {
        const asset = details.find((d) => d.id === kpi.asset);
        expect(
          asset?.members.find((m) => m.name === kpi.member)?.value,
          `${kpi.asset}.${kpi.member}`,
        ).toBeNumber();
      } else if (kpi.kind === "line") {
        expect(lines?.some((line) => line.line === kpi.line && line.stations.length > 0)).toBe(
          true,
        );
      }
    }
    for (const key of Object.keys(view.labels)) expect(assets.map((a) => a.id)).toContain(key);
    for (const key of [...Object.keys(view.symbols), ...Object.keys(view.inspector)]) {
      const matches = assets.filter((a) => a.id === key || a.model === key);
      expect(matches.length, key).toBeGreaterThan(0);
      const inspector = view.inspector[key];
      if (!inspector) continue;
      for (const asset of matches) {
        const detail = details.find((d) => d.id === asset.id);
        expect(detail?.members.map((m) => m.name)).toEqual(
          expect.arrayContaining(inspector.trends ?? []),
        );
        expect(
          Object.values(detail?.controls ?? {})
            .flat()
            .map((c) => c.name),
        ).toEqual(expect.arrayContaining(inspector.controls));
      }
    }
  },
);
