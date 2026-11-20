import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog, type Engine } from "@miravo/core";
import { withEnvVar } from "../cli-test-setup.ts";
import {
  createFactoryEngine,
  loadAndValidateTemplate,
  loadStartTemplates,
} from "./engine-setup.ts";
import { discardedNotice } from "./persistence-notice.ts";
import { buildRuntimeTemplateBundleMap, createRuntimeTemplateLoader } from "./template-loader.ts";

const ALPHA = "alpha-pump-001";
const BETA = "beta-pump-001";

let root: string;
let home: string;

const MODEL = JSON.stringify({
  schema_version: "2",
  model: { name: "pump" },
  parameters: { rated_rpm: { type: "float", default: 1500 } },
  members: {
    rpm: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: { type: "sine", center: "$param.rated_rpm", amplitude: 1, period: 60 },
    },
  },
});

function templateBody(name: string): string {
  return JSON.stringify({
    kind: "MiravoTemplate",
    version: "1",
    name,
    areas: [{ name: "area", lines: [{ name: "line", assets: [{ model: "pump", count: 1 }] }] }],
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-template-restart-"));
  home = join(root, "home");
  await Bun.write(join(root, "pump.asset.yaml"), MODEL);
  await Bun.write(join(root, "alpha.miravo.yaml"), templateBody("alpha"));
  await Bun.write(join(root, "beta.miravo.yaml"), templateBody("beta"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function bootFactory(paths: readonly string[]): Promise<Engine> {
  const catalog = new ContentCatalog({ cwd: root, miravoHome: home });
  const [first = ""] = paths;
  const options = { seed: 7, mqtt: false };
  const loaded = await loadAndValidateTemplate(first, options, catalog);
  const engine = createFactoryEngine(
    loaded.template,
    loaded.seed,
    options,
    first,
    "restart-test",
    loaded.builtinModelRoots,
    catalog,
  );
  engine.setTemplateLoader(
    createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
  );
  await loadStartTemplates(engine, paths);
  await engine.start();
  return engine;
}

function ratedRpm(engine: Engine, assetId: string): unknown {
  return engine.runtime.getAsset(assetId)?.parameters["rated_rpm"];
}

describe("restart restores every saved template", () => {
  test("-t a,b: both templates come back with their state", async () => {
    await withEnvVar("MIRAVO_HOME", home, async () => {
      const alpha = join(root, "alpha.miravo.yaml");
      const beta = join(root, "beta.miravo.yaml");
      const first = await bootFactory([alpha, beta]);
      expect(first.runtime.getAssetCount()).toBe(2);
      await first.execute({
        type: "setParameter",
        assetId: ALPHA,
        parameter: "rated_rpm",
        value: 111,
      });
      await first.execute({
        type: "setParameter",
        assetId: BETA,
        parameter: "rated_rpm",
        value: 222,
      });
      for (let i = 0; i < 3; i++) first.scheduler.tick();
      await first.stop();

      const second = await bootFactory([alpha, beta]);
      expect(second.getLoadedTemplates().map((t) => t.templateName)).toEqual(["alpha", "beta"]);
      for (let i = 0; i < 3; i++) second.scheduler.tick();
      expect(ratedRpm(second, ALPHA)).toBe(111);
      expect(ratedRpm(second, BETA)).toBe(222);
      await second.stop();
    });
  });

  test("a runtime load survives restart", async () => {
    await withEnvVar("MIRAVO_HOME", home, async () => {
      const alpha = join(root, "alpha.miravo.yaml");
      const beta = join(root, "beta.miravo.yaml");
      const first = await bootFactory([alpha]);
      const loadResult = await first.execute({ type: "loadTemplate", templatePath: beta });
      expect(loadResult.success).toBe(true);
      await first.execute({
        type: "setParameter",
        assetId: BETA,
        parameter: "rated_rpm",
        value: 333,
      });
      await first.stop();

      const second = await bootFactory([alpha]);
      expect(second.getLoadedTemplates().map((t) => t.templateName)).toEqual(["alpha", "beta"]);
      for (let i = 0; i < 3; i++) second.scheduler.tick();
      expect(ratedRpm(second, BETA)).toBe(333);
      await second.stop();
    });
  });
});

describe("restart after changes", () => {
  test("a changed template loads fresh with a notice naming it; the others restore", async () => {
    await withEnvVar("MIRAVO_HOME", home, async () => {
      const alpha = join(root, "alpha.miravo.yaml");
      const beta = join(root, "beta.miravo.yaml");
      const first = await bootFactory([alpha, beta]);
      await first.execute({
        type: "setParameter",
        assetId: ALPHA,
        parameter: "rated_rpm",
        value: 111,
      });
      await first.execute({
        type: "setParameter",
        assetId: BETA,
        parameter: "rated_rpm",
        value: 222,
      });
      await first.stop();
      await Bun.write(beta, `${await Bun.file(beta).text()}\n# edited\n`);

      const catalog = new ContentCatalog({ cwd: root, miravoHome: home });
      const loaded = await loadAndValidateTemplate(alpha, { seed: 7, mqtt: false }, catalog);
      const second = createFactoryEngine(
        loaded.template,
        loaded.seed,
        { seed: 7, mqtt: false },
        alpha,
        "restart-test",
        loaded.builtinModelRoots,
        catalog,
      );
      const notices: string[] = [];
      second.bus.on("engine:template-state-discarded", (evt) => notices.push(discardedNotice(evt)));
      second.setTemplateLoader(
        createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
      );
      await loadStartTemplates(second, [alpha]);
      await second.start();

      expect(notices).toEqual([
        "Saved state discarded for template 'beta': template file changed since it was saved. Loaded fresh.",
      ]);
      expect(second.getLoadedTemplates().map((t) => t.templateId)).toEqual(["alpha", "beta"]);
      expect(ratedRpm(second, ALPHA)).toBe(111);
      expect(ratedRpm(second, BETA)).toBe(1500);
      await second.stop();
    });
  });

  test("reset persists an empty factory; -t on the next start loads that template fresh", async () => {
    await withEnvVar("MIRAVO_HOME", home, async () => {
      const alpha = join(root, "alpha.miravo.yaml");
      const first = await bootFactory([alpha]);
      await first.execute({
        type: "setParameter",
        assetId: ALPHA,
        parameter: "rated_rpm",
        value: 111,
      });
      expect((await first.execute({ type: "resetFactory" })).success).toBe(true);
      await first.stop();

      const second = await bootFactory([alpha]);
      for (let i = 0; i < 3; i++) second.scheduler.tick();
      expect(second.getLoadedTemplates().map((t) => [t.templateId, t.assetIds])).toEqual([
        ["alpha", ["alpha-pump-001"]],
      ]);
      expect(ratedRpm(second, ALPHA)).toBe(1500);
      await second.stop();
    });
  });
});
