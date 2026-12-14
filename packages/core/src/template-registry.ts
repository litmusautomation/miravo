import type { LoadedTemplate, PersistedAsset } from "@miravo/shared";
import { MiravoError, parseGeneratedAssetName } from "@miravo/shared";
import { type AssetRuntime, removeForTemplate } from "./asset-runtime.ts";
import { getLoadedTemplates } from "./engine-introspection.ts";
import type { EventBus } from "./event-bus.ts";
import type { Scheduler } from "./scheduler.ts";

/**
 * Loads one template into the runtime and returns what it spawned. Must refuse (throw) when
 * `loaded` already holds the template's id, before it spawns anything.
 */
export type TemplateLoaderFn = (
  templatePath: string,
  runtime: AssetRuntime,
  loaded: ReadonlyMap<string, LoadedTemplate>,
) => LoadedTemplate;

/** The factory's loaded templates, keyed by template id. A template loads at most once. */
export class TemplateRegistry {
  readonly #templates = new Map<string, LoadedTemplate>();
  /** Per template, the counter value each generated-id prefix started from when it loaded. */
  readonly #idFloors = new Map<string, ReadonlyMap<string, number>>();
  #loader: TemplateLoaderFn | null = null;

  constructor(
    private readonly runtime: AssetRuntime,
    private readonly scheduler: Scheduler,
    private readonly bus: EventBus,
  ) {}

  setLoader(loader: TemplateLoaderFn): void {
    this.#loader = loader;
  }

  get hasLoader(): boolean {
    return this.#loader !== null;
  }

  get size(): number {
    return this.#templates.size;
  }

  /** Loaded templates by id, as the loader sees them. */
  get loaded(): ReadonlyMap<string, LoadedTemplate> {
    return this.#templates;
  }

  get(templateId: string): LoadedTemplate | undefined {
    return this.#templates.get(templateId);
  }

  /** Loaded templates with live asset ids. */
  list(): readonly LoadedTemplate[] {
    return getLoadedTemplates([...this.#templates.values()], this.runtime);
  }

  /** Generated-id floors the template loaded with; restore passes them back to `load`. */
  idFloors(templateId: string): ReadonlyMap<string, number> {
    return this.#idFloors.get(templateId) ?? new Map();
  }

  /**
   * Load a template and emit `template:loaded`. Throws when it cannot load. `idFloors` starts the
   * generated-id counters where the saved load started, so the template gets its saved ids back.
   */
  load(templatePath: string, idFloors?: ReadonlyMap<string, number>): LoadedTemplate {
    if (!this.#loader) {
      throw new MiravoError(
        "Template loading not available.",
        "The engine was not configured with a template loader. This command requires the CLI runtime.",
      );
    }
    const loader = this.#loader;
    const run = () => loader(templatePath, this.runtime, this.#templates);
    const loaded = idFloors ? this.runtime.withIdFloors(idFloors, run) : run();
    const floors = new Map<string, number>();
    for (const id of loaded.assetIds) {
      const parsed = parseGeneratedAssetName(id);
      if (!parsed) continue;
      floors.set(
        parsed.prefix,
        Math.min(floors.get(parsed.prefix) ?? parsed.counter, parsed.counter - 1),
      );
    }
    this.#idFloors.set(loaded.templateId, floors);
    this.#templates.set(loaded.templateId, loaded);
    this.bus.emit("template:loaded", { templateId: loaded.templateId, assetIds: loaded.assetIds });
    return loaded;
  }

  /**
   * Load a saved template from its saved id floors so it gets its saved ids back. A copy already
   * loaded from other floors (a boot `-t`) reloads; if the floored load fails, it loads plainly.
   */
  loadFromFloors(
    templateId: string,
    templatePath: string,
    floors: ReadonlyMap<string, number>,
  ): LoadedTemplate {
    const current = this.#templates.get(templateId);
    const currentFloors = this.idFloors(templateId);
    const same =
      currentFloors.size === floors.size &&
      [...floors].every(([prefix, value]) => currentFloors.get(prefix) === value);
    if (current && same) return current;
    if (current) this.unload(templateId);
    try {
      return this.load(templatePath, floors);
    } catch {
      return this.load(templatePath);
    }
  }

  /** Ids of the live assets a template owns. */
  assetIds(templateId: string): string[] {
    return [...this.runtime.getAssets()]
      .filter(([, node]) => node.templateId === templateId)
      .map(([id]) => id);
  }

  /** Remove a template's assets, reset its id counters and emit `template:unloaded`. */
  unload(templateId: string): LoadedTemplate | undefined {
    const template = this.#templates.get(templateId);
    if (!template) return undefined;
    const owned = this.assetIds(templateId);
    for (const id of owned) this.dropAsset(id);
    this.#templates.delete(templateId);
    this.#idFloors.delete(templateId);
    this.runtime.resetCounters(templateId);
    this.runtime.setTemplateRandomFaults(templateId, true);
    this.bus.emit("template:unloaded", { templateId, assetCount: owned.length });
    return template;
  }

  /** Drop one asset a template loaded but the saved state no longer has. */
  dropAsset(assetId: string): void {
    this.runtime.lines.remove(assetId);
    this.runtime[removeForTemplate](assetId);
    this.scheduler.removeAsset(assetId);
  }

  /** Replace a freshly loaded asset with its persisted state. */
  restoreOver(saved: PersistedAsset): void {
    this.runtime[removeForTemplate](saved.id);
    this.scheduler.removeAsset(saved.id);
    this.runtime.restoreAsset(saved);
  }

  /** Remove every asset and template and reset all id counters (factory reset and restore). */
  clear(): void {
    for (const [id] of [...this.runtime.getAssets()]) {
      this.runtime[removeForTemplate](id);
      this.scheduler.removeAsset(id);
    }
    this.#templates.clear();
    this.#idFloors.clear();
    this.runtime.resetCounters();
    this.runtime.lines.reset();
  }
}
