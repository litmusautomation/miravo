import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../packages/cli/src/commands/start/template-loader.ts";
import { ContentCatalog } from "../../packages/core/src/content/index.ts";
import { createEngine } from "../../packages/core/src/engine.ts";

const KESTREL = "proveit-kestrel-pharma";
const SEED = 20270214;
export const HOUR = 3600;
export const DAY = 24 * HOUR;

const TEMPLATE_DIR = resolve(import.meta.dir, "../../packages/content/templates", KESTREL);

export interface KestrelRig {
  readonly engine: ReturnType<typeof createEngine>;
  /** Asset id as the CLI loader scopes it. */
  readonly id: (name: string) => string;
  value(name: string, member: string): number | string | boolean | undefined;
  num(name: string, member: string): number;
  tick(count?: number): void;
  simTime(): number;
  close(): Promise<void>;
}

/**
 * Boot the Kestrel template through the loader `miravo start` uses (`loadTemplate` on the engine),
 * so ids are scoped, station members are checked and bindings resolve as they do live.
 * `failRate` writes a copy of the built-in template with the lab tests' fail rate changed.
 */
export async function bootKestrel(options: {
  readonly multiplier: number;
  readonly failRate?: number;
}): Promise<KestrelRig> {
  const root = await mkdtemp(join(tmpdir(), "kestrel-rig-"));
  let templatePath = KESTREL;
  if (options.failRate !== undefined) {
    const copy = join(root, KESTREL);
    await cp(TEMPLATE_DIR, copy, { recursive: true });
    const file = join(copy, `${KESTREL}.miravo.yaml`);
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace("fail_rate: 0.004", `fail_rate: ${options.failRate}`));
    templatePath = copy;
  }
  const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
  const loader = createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog));
  const engine = createEngine({
    factoryName: "kestrel-rig",
    seed: SEED,
    timeMultiplier: options.multiplier,
    persistence: { enabled: false },
  });
  engine.setTemplateLoader(loader);
  const loaded = await engine.execute({ type: "loadTemplate", templatePath });
  if (!loaded.success) throw new Error(`Kestrel failed to load: ${loaded.error}`);
  const id = (name: string): string => `${KESTREL}-${name}`;
  const value = (name: string, member: string) =>
    engine.runtime.getAsset(id(name))?.members.get(member)?.value;
  return {
    engine,
    id,
    value,
    num(name, member) {
      const v = value(name, member);
      if (typeof v !== "number") throw new Error(`Expected numeric ${name}.${member}, got ${v}.`);
      return v;
    },
    tick(count = 1) {
      for (let i = 0; i < count; i++) engine.scheduler.tick();
    },
    simTime: () => engine.scheduler.getSimulationTime(),
    close: () => rm(root, { recursive: true, force: true }),
  };
}
