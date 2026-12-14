import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../commands/start/template-loader.ts";
import { DetroitPresenter } from "./index.ts";

export const cleanup: (() => void | Promise<void>)[] = [];
export async function disposePlant() {
  for (const dispose of cleanup.splice(0)) await dispose();
}
export const air = "acme-detroit-compressor-001";
export const start = { action: "start", mode: "free", drill: "air" };
export async function warmPlant(persist = false) {
  const home = await mkdtemp(join(tmpdir(), "miravo-presenter-"));
  const boot = async () => {
    const engine = createEngine({
      factoryName: "presenter",
      seed: 20261015,
      tickIntervalMs: 1000,
      persistence: { enabled: persist, stateDir: home },
    });
    const catalog = new ContentCatalog({ cwd: import.meta.dir, miravoHome: home });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    const templatePath = resolve(
      import.meta.dir,
      "../../../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml",
    );
    if (!persist) await engine.start();
    const result = await engine.execute({ type: "loadTemplate", templatePath });
    if (!result.success) throw new Error(result.error);
    if (persist) await engine.start();
    return engine;
  };
  const engine = await boot();
  for (let i = 0; i < 250; i++) engine.scheduler.tick();
  const runId = String(engine.graph.getNode("acme-detroit-cnc-op10")?.members.get("run_id")?.value);
  cleanup.push(async () => {
    await engine.stop();
    await rm(home, { recursive: true, force: true });
  });
  return { engine, boot, runId, home };
}

export async function plant(mqtt?: () => () => void, persist = false) {
  const { engine, boot, runId, home } = await warmPlant(persist);
  let time = Date.now();
  let elapsed = 0;
  function move(wallMs: number, elapsedMs: number) {
    time += wallMs;
    elapsed += elapsedMs;
  }
  const options = {
    engine,
    runId,
    path: join(home, "presenter.db"),
    now: () => time,
    monotonic: () => elapsed,
    ...(mqtt && { mqtt }),
  };
  const manager = new DetroitPresenter(options);
  cleanup.unshift(() => manager.close());
  function advance(seconds: number, simulate = true) {
    for (let i = 0; i < seconds; i++) {
      move(1000, 1000);
      if (simulate) {
        engine.scheduler.tick();
        manager.tick();
      }
    }
  }
  function send(data: object, operator = "sam") {
    return manager.command(operator, { runId, requestId: crypto.randomUUID(), ...data });
  }
  return { options, manager, send, advance, engine, boot, move };
}
