import { mkdir, open, rename, unlink } from "node:fs/promises";

import type {
  LoadedTemplate,
  PersistedAdapter,
  PersistedAsset,
  PersistedState,
  PersistedTemplate,
} from "@miravo/shared";
import { MiravoError, PERSISTED_STATE_VERSION, PersistedStateSchema } from "@miravo/shared";
import { type AssetRuntime, DuplicateAssetIdError } from "./asset-runtime.ts";
import type { EventBus, MiravoEvents } from "./event-bus.ts";
import { findLoadedByPath, hashEntryFile, matchSavedTemplates } from "./persistence-match.ts";
import { persistableConfig } from "./secret-config.ts";
import type { TemplateRegistry } from "./template-registry.ts";

interface StatePersistenceOptions {
  readonly factoryName: string;
  readonly stateDir: string;
  readonly runtime: AssetRuntime;
  readonly bus: EventBus;
  readonly templates: TemplateRegistry;
  readonly getAdapters: () => readonly PersistedAdapter[];
  readonly restoreAdapter: (adapter: PersistedAdapter) => Promise<void>;
  readonly ensureModelRegistered?: ((modelName: string) => Promise<void> | void) | undefined;
}

const SAVE_DEBOUNCE_MS = 100;

function stripAdapterSecrets(adapter: PersistedAdapter): PersistedAdapter {
  const { config, secretPaths } = persistableConfig(adapter.name, adapter.config);
  const paths = [
    ...new Map(
      [...(adapter.secretPaths ?? []), ...secretPaths].map((path) => [
        JSON.stringify(path),
        [...path],
      ]),
    ).values(),
  ];
  return {
    name: adapter.name,
    enabled: adapter.enabled,
    config,
    ...(paths.length > 0 ? { secretPaths: paths } : {}),
  };
}

class StatePersistence {
  readonly #factoryName: string;
  readonly #stateDir: string;
  readonly #runtime: AssetRuntime;
  readonly #bus: EventBus;
  readonly #templates: TemplateRegistry;
  readonly #getAdapters: () => readonly PersistedAdapter[];
  readonly #restoreAdapter: (adapter: PersistedAdapter) => Promise<void>;
  readonly #ensureModelRegistered: ((modelName: string) => Promise<void> | void) | undefined;
  #enabled = false;
  #cleared = false;
  #saveTimeout: ReturnType<typeof setTimeout> | null = null;
  #writeChain: Promise<void> = Promise.resolve();

  readonly #onAssetCreated = (): void => this.save();
  readonly #onAssetRemoved = (): void => this.save();
  readonly #onTemplateLoaded = (): void => this.save();
  readonly #onTemplateUnloaded = (): void => this.save();
  readonly #unrestoredAdapters = new Map<string, PersistedAdapter>();
  readonly #onAdapterEnabled = (event: MiravoEvents["adapter:enabled"]): void => {
    this.#unrestoredAdapters.delete(event.name);
    this.save();
  };
  readonly #onAdapterDisabled = (event: MiravoEvents["adapter:disabled"]): void => {
    this.#unrestoredAdapters.delete(event.name);
    this.save();
  };
  readonly #onReset = (): void => this.#unrestoredAdapters.clear();

  constructor(options: StatePersistenceOptions) {
    this.#factoryName = options.factoryName;
    this.#stateDir = options.stateDir;
    this.#runtime = options.runtime;
    this.#bus = options.bus;
    this.#templates = options.templates;
    this.#getAdapters = options.getAdapters;
    this.#restoreAdapter = options.restoreAdapter;
    this.#ensureModelRegistered = options.ensureModelRegistered;
  }

  getStateFilePath(): string {
    return `${this.#stateDir}/${this.#factoryName}.json`;
  }

  /** True while saves are written: from a successful start until stop. */
  isEnabled(): boolean {
    return this.#enabled;
  }

  enable(): void {
    if (this.#enabled) return;
    this.#enabled = true;
    this.#cleared = false;

    this.#bus.on("asset:created", this.#onAssetCreated);
    this.#bus.on("asset:removed", this.#onAssetRemoved);
    this.#bus.on("template:loaded", this.#onTemplateLoaded);
    this.#bus.on("template:unloaded", this.#onTemplateUnloaded);
    this.#bus.on("adapter:enabled", this.#onAdapterEnabled);
    this.#bus.on("adapter:disabled", this.#onAdapterDisabled);
    this.#bus.on("engine:reset", this.#onReset);
  }

  async disable(options?: { readonly flush?: boolean }): Promise<void> {
    if (this.#enabled) {
      this.#enabled = false;
      this.#bus.off("asset:created", this.#onAssetCreated);
      this.#bus.off("asset:removed", this.#onAssetRemoved);
      this.#bus.off("template:loaded", this.#onTemplateLoaded);
      this.#bus.off("template:unloaded", this.#onTemplateUnloaded);
      this.#bus.off("adapter:enabled", this.#onAdapterEnabled);
      this.#bus.off("adapter:disabled", this.#onAdapterDisabled);
      this.#bus.off("engine:reset", this.#onReset);
    }

    if (options?.flush && !this.#cleared) {
      await this.flush();
      return;
    }

    this.#cancelPendingSave();
    await this.#writeChain;
  }

  async serializeState(): Promise<PersistedState> {
    const assets: PersistedAsset[] = [];
    for (const [id, node] of this.#runtime.getAssets()) {
      const lifecycleState = this.#runtime.serializeLifecycleState(id);
      assets.push({
        id,
        model: node.assetType,
        browsePath: [...node.browsePath],
        parameters: { ...node.parameters },
        lifecycleStage: node.lifecycleStage,
        operatingHours: node.operatingHours,
        activeFaults: [...node.activeFaults],
        observationState: this.#serializeObservationState(id),
        faultState: this.#runtime.serializeFaultStates(id),
        ...(lifecycleState ? { lifecycleState } : {}),
        ...(node.displayName !== id ? { displayName: node.displayName } : {}),
        ...(node.templateId !== undefined ? { templateId: node.templateId } : {}),
        ...(node.protocolScope !== undefined ? { protocolScope: [...node.protocolScope] } : {}),
        ...(node.templateBindings !== undefined
          ? { inputBindings: { ...node.templateBindings } }
          : {}),
      });
    }

    const templates: PersistedTemplate[] = [];
    for (const template of this.#templates.list()) {
      templates.push({
        templateId: template.templateId,
        templateName: template.templateName,
        templatePath: template.templatePath,
        entryHash: template.entryHash ?? (await hashEntryFile(template.templatePath)),
        idFloors: Object.fromEntries(this.#templates.idFloors(template.templateId)),
      });
    }

    const models: string[] = [];
    for (const [name] of this.#runtime.getModels()) {
      models.push(name);
    }

    const current = this.#getAdapters().map(stripAdapterSecrets);
    const currentNames = new Set(current.map((adapter) => adapter.name));
    const adapters = [
      ...current.map((adapter) =>
        adapter.enabled ? adapter : (this.#unrestoredAdapters.get(adapter.name) ?? adapter),
      ),
      ...[...this.#unrestoredAdapters.values()].filter(
        (adapter) => !currentNames.has(adapter.name),
      ),
    ];

    return {
      version: PERSISTED_STATE_VERSION,
      savedAt: new Date().toISOString(),
      factoryName: this.#factoryName,
      models,
      assets: assets,
      templates,
      adapters,
    };
  }

  save(): void {
    if (!this.#enabled) return;

    this.#cleared = false;
    this.#cancelPendingSave();
    this.#saveTimeout = setTimeout(() => {
      this.#saveTimeout = null;
      if (!this.#enabled) return;
      void this.#enqueueWrite();
    }, SAVE_DEBOUNCE_MS);
  }

  async flush(): Promise<void> {
    this.#cancelPendingSave();
    await this.#enqueueWrite();
  }

  /** Write the current state now and reject if the write fails. No-op while persistence is not enabled. */
  async flushIfEnabled(): Promise<void> {
    if (!this.#enabled) return;
    this.#cancelPendingSave();
    await this.#enqueueWrite(true);
  }

  async load(): Promise<PersistedState | null> {
    const filePath = this.getStateFilePath();
    const file = Bun.file(filePath);
    let exists: boolean;
    try {
      exists = await file.exists();
    } catch (err) {
      this.#warn(
        `Failed to check state file at ${filePath}: ${err instanceof Error ? err.message : String(err)}. Starting fresh without deleting the snapshot. Fix: check file permissions and retry startup.`,
        "persistence:load",
      );
      return null;
    }
    if (!exists) {
      return null;
    }

    let content: string;
    try {
      content = await file.text();
    } catch (err) {
      this.#warn(
        `Failed to read state from ${filePath}: ${err instanceof Error ? err.message : String(err)}. Starting fresh without deleting the snapshot. Fix: check file permissions and retry startup.`,
        "persistence:load",
      );
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content) as unknown;
    } catch (err) {
      await this.#quarantineStateFile(filePath);
      this.#warn(
        `State file at ${filePath} is not valid JSON and was moved to ${filePath}.corrupt. Fix: inspect the corrupt file, repair it, or delete it to start fresh. ${err instanceof Error ? err.message : String(err)}`,
        "persistence:load",
      );
      return null;
    }

    try {
      const rawVersion = (parsed as { version?: unknown } | null)?.version;
      if (typeof rawVersion === "number" && rawVersion !== PERSISTED_STATE_VERSION) {
        await this.#quarantineStateFile(filePath);
        this.#warn(
          `State file at ${filePath} is version ${rawVersion}, expected ${PERSISTED_STATE_VERSION}. Moved to ${filePath}.corrupt; starting fresh.`,
          "persistence:load",
        );
        return null;
      }
      const result = PersistedStateSchema.safeParse(parsed);
      if (!result.success) {
        await this.#quarantineStateFile(filePath);
        this.#warn(
          `State file at ${filePath} failed schema validation and was moved to ${filePath}.corrupt. Fix: inspect the corrupt file, repair fields reported by validation, or delete it to start fresh.`,
          "persistence:load",
        );
        return null;
      }
      return result.data;
    } catch (err) {
      this.#warn(
        `Failed to validate state from ${filePath}: ${err instanceof Error ? err.message : String(err)}. Starting fresh without deleting the snapshot. Fix: check file permissions and retry startup.`,
        "persistence:load",
      );
      return null;
    }
  }

  async clear(): Promise<void> {
    this.#cancelPendingSave();
    this.#unrestoredAdapters.clear();
    this.#cleared = true;
    const deletion = this.#writeChain.then(() => this.#deleteStateFiles());
    this.#writeChain = deletion.catch(() => {});
    await deletion;
  }

  async restore(state: PersistedState): Promise<{
    assetCount: number;
    templateCount: number;
    adapterCount: number;
    failedAdapters: readonly string[];
  }> {
    for (const [id, node] of [...this.#runtime.getAssets()]) {
      if (node.templateId === undefined) this.#templates.dropAsset(id);
    }
    this.#unloadTemplatesClaimingSavedIds(state);
    const { assetCount: templateAssetCount, templateCount } = await this.#restoreTemplates(state);
    let assetCount = templateAssetCount;
    for (const asset of state.assets) {
      if (asset.templateId !== undefined) continue;
      try {
        if (!this.#runtime.getModel(asset.model) && this.#ensureModelRegistered) {
          await this.#ensureModelRegistered(asset.model);
        }

        if (!this.#runtime.getModel(asset.model)) {
          this.#warn(
            `Skipping persisted asset "${asset.id}" because model "${asset.model}" is unavailable.`,
            "persistence:restore",
          );
          continue;
        }

        this.#runtime.restoreAsset(asset);
        assetCount++;
      } catch (err) {
        this.#warn(
          `Failed to restore asset "${asset.id}": ${err instanceof Error ? err.message : String(err)}`,
          "persistence:restore",
        );
      }
    }

    const failedAdapters: string[] = [];
    const restoredAdapterCounts = await Promise.all(
      state.adapters.map(async (adapter) => {
        try {
          await this.#restoreAdapter(stripAdapterSecrets(adapter));
          return adapter.enabled ? 1 : 0;
        } catch (err) {
          this.#unrestoredAdapters.set(adapter.name, stripAdapterSecrets(adapter));
          failedAdapters.push(adapter.name);
          this.#warn(
            `Failed to restore adapter "${adapter.name}": ${err instanceof Error ? err.message : String(err)}`,
            "persistence:restore",
          );
          return 0;
        }
      }),
    );
    const adapterCount = restoredAdapterCounts.reduce<number>((total, count) => total + count, 0);

    return { assetCount, templateCount, adapterCount, failedAdapters };
  }

  #unloadTemplatesClaimingSavedIds(state: PersistedState): void {
    const savedOwners = new Map<string, PersistedAsset>();
    for (const asset of state.assets) savedOwners.set(asset.id, asset);
    const savedPaths = new Map(state.templates.map((t) => [t.templateId, t.templatePath]));
    for (const [id, node] of [...this.#runtime.getAssets()]) {
      const owner = savedOwners.get(id);
      if (node.templateId === undefined || owner === undefined) continue;
      const loaded = this.#templates.get(node.templateId);
      if (!loaded) continue;
      if (owner.templateId !== undefined) {
        if (owner.templateId === node.templateId) continue;
        if (savedPaths.get(owner.templateId) === loaded.templatePath) continue;
      }
      this.#unloadClaimant(node.templateId, id, owner.templateId);
    }
  }

  #unloadClaimant(templateId: string, assetId: string, ownerTemplateId: string | undefined): void {
    this.#templates.unload(templateId);
    const holder =
      ownerTemplateId === undefined
        ? "a saved standalone asset"
        : `saved template "${ownerTemplateId}"`;
    this.#warn(
      `Template "${templateId}" was not loaded: it defines asset ID "${assetId}", which ${holder} already owns. Fix: rename that asset ID in the template or remove the conflicting saved ${ownerTemplateId === undefined ? "asset" : "template"}.`,
      "persistence:restore",
    );
  }

  #reloadSavedTemplate(
    saved: PersistedTemplate,
    match: "changed" | "unchanged",
    savedTemplates: readonly PersistedTemplate[],
  ): LoadedTemplate | undefined {
    for (;;) {
      try {
        return match === "changed"
          ? (this.#templates.get(saved.templateId) ?? this.#templates.load(saved.templatePath))
          : this.#templates.loadFromFloors(
              saved.templateId,
              saved.templatePath,
              new Map(Object.entries(saved.idFloors)),
            );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const claimedId = err instanceof DuplicateAssetIdError ? err.assetId : undefined;
        const claimant =
          claimedId === undefined
            ? undefined
            : this.#runtime.getAssets().get(claimedId)?.templateId;
        const loaded = claimant === undefined ? undefined : this.#templates.get(claimant);
        const isSaved =
          loaded !== undefined &&
          savedTemplates.some(
            (t) => t.templateId === loaded.templateId || t.templatePath === loaded.templatePath,
          );
        if (claimedId !== undefined && loaded !== undefined && !isSaved) {
          this.#unloadClaimant(loaded.templateId, claimedId, saved.templateId);
          continue;
        }
        this.#warn(
          `Failed to reload template "${saved.templateId}" from "${saved.templatePath}": ${message}`,
          "persistence:restore",
        );
        return undefined;
      }
    }
  }

  async #restoreTemplates(
    state: PersistedState,
  ): Promise<{ assetCount: number; templateCount: number }> {
    const savedAssets = new Map<string, PersistedAsset[]>();
    for (const asset of state.assets) {
      if (asset.templateId === undefined) continue;
      savedAssets.set(asset.templateId, [...(savedAssets.get(asset.templateId) ?? []), asset]);
    }

    let assetCount = 0;
    let templateCount = 0;
    const matches = await matchSavedTemplates(state.templates, this.#templates.loaded);
    for (const { saved, match } of matches) {
      const discard = (reason: "changed" | "not-found", loadedAs?: string): void =>
        this.#bus.emit("engine:template-state-discarded", {
          templateId: saved.templateId,
          templateName: saved.templateName,
          templatePath: saved.templatePath,
          reason,
          ...(loadedAs === undefined ? {} : { loadedAs }),
        });
      if (match === "not-found") {
        discard(match);
        continue;
      }
      const loadedAtPath = findLoadedByPath(this.#templates.loaded, saved.templatePath);
      if (loadedAtPath && loadedAtPath.templateId !== saved.templateId) {
        discard("changed", loadedAtPath.templateId);
        continue;
      }
      if (!loadedAtPath && this.#templates.get(saved.templateId)) {
        discard("changed");
        continue;
      }
      if (match === "changed") discard(match);

      const template = this.#reloadSavedTemplate(saved, match, state.templates);
      if (!template) continue;
      if (match === "changed") continue;
      if (template.templateId !== saved.templateId) {
        discard("changed", template.templateId);
        continue;
      }
      if (template.entryHash !== undefined && template.entryHash !== saved.entryHash) {
        discard("changed");
        continue;
      }

      const byId = new Map((savedAssets.get(saved.templateId) ?? []).map((a) => [a.id, a]));
      for (const id of this.#templates.assetIds(saved.templateId)) {
        const asset = byId.get(id);
        try {
          if (asset) {
            this.#templates.restoreOver(asset);
            assetCount++;
          } else {
            this.#templates.dropAsset(id);
          }
        } catch (err) {
          this.#warn(
            `Failed to restore asset "${id}": ${err instanceof Error ? err.message : String(err)}`,
            "persistence:restore",
          );
        }
      }
      templateCount++;
    }
    return { assetCount, templateCount };
  }

  #cancelPendingSave(): boolean {
    if (!this.#saveTimeout) {
      return false;
    }
    clearTimeout(this.#saveTimeout);
    this.#saveTimeout = null;
    return true;
  }

  async #enqueueWrite(strict = false): Promise<void> {
    let failure: unknown;
    const runWrite = async (): Promise<void> => {
      try {
        await this.#writeState();
      } catch (err) {
        failure = err;
        this.#bus.emit("engine:error", {
          error:
            err instanceof Error
              ? err
              : new MiravoError(String(err), "State persistence save failed."),
          context: "persistence:save",
        });
      }
    };

    this.#writeChain = this.#writeChain.then(runWrite, runWrite);
    await this.#writeChain;
    if (strict && failure !== undefined) throw failure;
  }

  async #writeState(): Promise<void> {
    const state = await this.serializeState();
    const filePath = this.getStateFilePath();
    const tempPath = `${filePath}.tmp`;

    await mkdir(this.#stateDir, { recursive: true });
    await Bun.write(tempPath, JSON.stringify(state, null, 2));
    const tempHandle = await open(tempPath, "r+");
    try {
      await tempHandle.sync();
    } finally {
      await tempHandle.close();
    }
    await rename(tempPath, filePath);
    const dirHandle = await open(this.#stateDir, "r");
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  }

  async #quarantineStateFile(filePath: string): Promise<void> {
    try {
      await rename(filePath, `${filePath}.corrupt`);
    } catch (err) {
      this.#warn(
        `Failed to quarantine invalid state file at ${filePath}: ${err instanceof Error ? err.message : String(err)}. Fix: move or delete the invalid file manually before restarting.`,
        "persistence:load",
      );
    }
  }

  async #deleteStateFiles(): Promise<void> {
    const filePath = this.getStateFilePath();
    await this.#unlinkIfExists(filePath);
    await this.#unlinkIfExists(`${filePath}.tmp`);
  }

  async #unlinkIfExists(filePath: string): Promise<void> {
    try {
      await unlink(filePath);
    } catch (err) {
      const isENOENT =
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code: string }).code === "ENOENT";
      if (!isENOENT) {
        throw err;
      }
    }
  }

  #serializeObservationState(assetId: string): Record<string, Record<string, unknown>> {
    const chains = this.#runtime.getObservationChains(assetId);
    if (!chains || chains.size === 0) return {};
    const state: Record<string, Record<string, unknown>> = {};
    for (const [memberName, chain] of chains) {
      const serialized = chain.serialize();
      if (Object.keys(serialized).length > 0) {
        state[memberName] = serialized;
      }
    }
    return state;
  }

  #warn(message: string, context: string): void {
    this.#bus.emit("engine:warn", { message, context });
  }
}

function createStatePersistence(options: StatePersistenceOptions): StatePersistence {
  return new StatePersistence(options);
}

export { createStatePersistence, StatePersistence };
