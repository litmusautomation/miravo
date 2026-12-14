import type {
  AssetModel,
  Fault,
  Generator,
  Lifecycle,
  MemberScalar,
  MemberWriteResult,
  ParameterDefinition,
  PersistedAsset,
  SeededRNG,
  SpawnOptions,
} from "@miravo/shared";
import {
  buildGeneratedAssetName,
  IDENTIFIER_REGEX,
  LifecycleSchema,
  MAX_ASSET_COUNT,
  MAX_CONFIGURABLE_ASSET_COUNT,
  MiravoError,
  PARAM_REFERENCE_REGEX,
  validateAssetNameInput,
} from "@miravo/shared";
import { resolveBindings, resolveDisplay } from "./asset-display.ts";
import type { AssetGraph, AssetNode, MemberValue } from "./asset-graph.ts";
import { AssetIdCounters } from "./asset-id-counters.ts";
import { AssetRuntimeWriters } from "./asset-runtime-writers.ts";
import type { EventBus } from "./event-bus.ts";
import type { FaultState, FaultTriggerResult } from "./fault-engine.ts";
import { clampValue } from "./generators/generator-utils.ts";
import { createGenerator } from "./generators/index.ts";
import { resolveParamRef } from "./generators/param-ref.ts";
import type { PersistedLifecycleState } from "./lifecycle.ts";
import { forkAssetRng } from "./line/rng.ts";
import { LineRuntime } from "./line/runtime.ts";
import type { CompiledMember, CompiledModel } from "./model-compiler.ts";
import { compileModel } from "./model-compiler.ts";
import { createObservationChain, type ObservationChain } from "./observation/index.ts";
import { isBoundRangePhrase, numericOverrideError } from "./parameter-validation.ts";
import { checkpointRNG } from "./rng.ts";
import { coerceToDataType, type SchedulerFaultEngine } from "./scheduler-helpers.ts";
import { maintenanceReferenceIssue } from "./template-lifecycle.ts";

export const removeForTemplate = Symbol("template teardown or replacement");

/** Thrown when an asset ID is already taken; `assetId` names the claimed ID. */
export class DuplicateAssetIdError extends MiravoError {
  readonly assetId: string;

  constructor(assetId: string, fix: string, context?: string) {
    super(`Asset ID "${assetId}" already exists.`, fix, context);
    this.assetId = assetId;
  }
}

interface AssetRuntimeLifecycle {
  initializeAsset(
    asset: AssetNode,
    lifecycle: Lifecycle | undefined,
    rng: SeededRNG,
    maintenance?: Lifecycle["maintenance"],
  ): void;
  restoreAsset(
    asset: AssetNode,
    model: CompiledModel,
    operatingHours: number,
    lifecycleStage: string,
    persisted?: PersistedLifecycleState,
  ): void;
  serializeAsset(assetId: string): PersistedLifecycleState | undefined;
  maintain(
    asset: AssetNode,
    model: CompiledModel,
    bus: EventBus,
    reason: "manual" | "scheduled",
    stage?: string,
  ): boolean;
  advanceLifecycle(
    asset: AssetNode,
    model: CompiledModel,
    elapsedHours: number,
    bus: EventBus,
    countAsRunning?: boolean,
  ): void;
  removeAsset(id: string): void;
}

interface AssetRuntimeFaultEngine extends Pick<SchedulerFaultEngine, "getFaultQuality"> {
  triggerFault(
    asset: AssetNode,
    fault: Fault,
    bus: EventBus,
    gradual?: boolean,
  ): FaultTriggerResult;
  restoreFaultState(
    asset: AssetNode,
    model: CompiledModel,
    persistedFaultState?: Record<string, unknown>,
  ): void;
  serializeFaultStates(assetId: string): Record<string, FaultState>;
  clearFault(asset: AssetNode, faultName: string, bus: EventBus): boolean;
  cancelPrecursors(asset: AssetNode): void;
  removeAsset(id: string): void;
}

interface AssetRuntimeOptions {
  readonly maxAssetCount?: number;
}

function resolveMaxAssetCount(value: number | undefined): number {
  if (value === undefined) return MAX_ASSET_COUNT;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CONFIGURABLE_ASSET_COUNT) {
    throw new MiravoError(
      `Invalid TwinRuntime maxAssetCount: ${value}.`,
      `Pass a safe integer between 1 and ${MAX_CONFIGURABLE_ASSET_COUNT}.`,
    );
  }
  return value;
}

function validateBrowsePathPrefix(prefix: string): void {
  const segments = prefix.split("/");
  if (segments.length === 0 || segments.some((segment) => segment.length === 0)) {
    throw new MiravoError(
      `Invalid unsBasePath "${prefix}".`,
      "Use slash-delimited path segments without empty parts, e.g. site/area/line.",
    );
  }

  for (const segment of segments) {
    if (!IDENTIFIER_REGEX.test(segment)) {
      throw new MiravoError(
        `Invalid unsBasePath segment "${segment}" in "${prefix}".`,
        "Use only letters, numbers, underscores, or hyphens for each segment (1-64 chars).",
      );
    }
  }
}

function validateMaintenanceOption(
  modelName: string,
  compiled: CompiledModel,
  raw: SpawnOptions["maintenance"],
): SpawnOptions["maintenance"] {
  if (raw === undefined) return;
  const parsed = LifecycleSchema.shape.maintenance.unwrap().safeParse(raw);
  if (!parsed.success)
    throw new MiravoError(
      `spawn("${modelName}"): invalid maintenance plan.`,
      parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; "),
    );
  const maintenance = parsed.data;
  if (!compiled.lifecycle) {
    throw new MiravoError(
      `spawn("${modelName}"): maintenance is set but model "${modelName}" has no lifecycle.`,
      "Remove maintenance from this asset, or use a model that declares lifecycle stages.",
    );
  }
  const issue = maintenanceReferenceIssue(maintenance, compiled.lifecycle, compiled.faults);
  if (issue)
    throw new MiravoError(`spawn("${modelName}"): maintenance ${issue.message}`, issue.fix);
  const target = maintenance.restores_to;
  if (target !== undefined && !compiled.lifecycleStagesByName.has(target)) {
    throw new MiravoError(
      `spawn("${modelName}"): maintenance restores_to "${target}" is not a lifecycle stage.`,
      `Use one of [${[...compiled.lifecycleStagesByName.keys()].join(", ")}].`,
    );
  }
  return maintenance;
}

function isNumericParameterDefinition(
  parameter: ParameterDefinition | undefined,
): parameter is Extract<ParameterDefinition, { type: "float" | "int" }> {
  return parameter?.type === "float" || parameter?.type === "int";
}

function validateInputBindings(
  modelName: string,
  compiled: CompiledModel,
  bindings: SpawnOptions["inputBindings"],
): void {
  for (const port of Object.keys(bindings ?? {})) {
    if (compiled.inputs?.[port]) continue;
    const declared = Object.keys(compiled.inputs ?? {});
    throw new MiravoError(
      `spawn("${modelName}"): input binding targets unknown port "${port}".`,
      `Bind one of the model's input ports: ${declared.length > 0 ? declared.join(", ") : "(model declares no inputs)"}.`,
    );
  }
}

function validateAssetNameOption(value: string, fieldName: "assetName" | "assetPrefix"): void {
  const message = validateAssetNameInput(value);
  if (!message) return;
  throw new MiravoError(`Invalid ${fieldName} "${value}".`, message);
}

function duplicateAssetIdError(
  id: string,
  modelName: string,
  assetName: string | undefined,
): DuplicateAssetIdError {
  return new DuplicateAssetIdError(
    id,
    assetName !== undefined
      ? "Choose a different assetName."
      : `Choose a different assetPrefix, or remove the existing asset before spawning "${modelName}".`,
  );
}

function buildExplicitAssetName(name: string): string {
  validateAssetNameOption(name, "assetName");
  return name.trim();
}

function buildMemberDefaults(
  members: readonly CompiledMember[],
  parameters: Readonly<Record<string, number | string | boolean>>,
): Map<string, MemberValue> {
  const result = new Map<string, MemberValue>();
  for (const member of members) {
    if (member.defaultValue === undefined) continue;
    let resolved: number | string | boolean | undefined;
    if (typeof member.defaultValue === "string") {
      const paramMatch = member.defaultValue.match(PARAM_REFERENCE_REGEX);
      if (paramMatch?.[1]) {
        resolved = parameters[paramMatch[1]];
      } else {
        resolved = member.defaultValue;
      }
    } else {
      resolved = member.defaultValue;
    }
    if (resolved !== undefined) {
      result.set(member.name, { value: resolved, timestamp: 0, quality: "good" });
    }
  }
  return result;
}

/**
 * Loads validated model definitions, spawns N assets with randomized parameter
 * variation, and manages per-asset state (lifecycle position, active faults,
 * current values). Exposes a Mutation API for runtime changes: add/remove assets,
 * trigger/clear faults, modify parameters.
 *
 * Asset IDs are derived from the model name's last segment plus a zero-padded
 * counter (e.g., "centrifugal-pump" → "pump-001", "pump-002").
 */
class AssetRuntime {
  readonly lines: LineRuntime;
  readonly #models = new Map<string, CompiledModel>();
  readonly #modelSources = new Map<string, string>();
  readonly #assets = new Map<string, AssetNode>();
  readonly #assetGenerators = new Map<string, Map<string, Generator>>();
  readonly #observationChains = new Map<string, Map<string, ObservationChain>>();
  readonly #assetRngs = new Map<string, SeededRNG>();
  readonly #memberOverrides = new Map<string, Map<string, MemberScalar>>();
  readonly #idCounters = new AssetIdCounters();
  readonly #templatesWithoutRandomFaults = new Set<string>();
  readonly #writers: AssetRuntimeWriters;
  readonly #maxAssetCount: number;

  constructor(
    private readonly bus: EventBus,
    private readonly graph: AssetGraph,
    private readonly rng: SeededRNG,
    private readonly lifecycleEngine: AssetRuntimeLifecycle,
    private readonly faultEngine: AssetRuntimeFaultEngine,
    options: AssetRuntimeOptions = {},
  ) {
    this.lines = new LineRuntime(this, bus);
    this.#maxAssetCount = resolveMaxAssetCount(options.maxAssetCount);
    this.#writers = new AssetRuntimeWriters(
      () => this.#assets,
      () => this.#models,
      this.#memberOverrides,
    );
  }

  /** Register a validated model for later spawning. Compiles and validates. Overwrites any existing model with the same name. */
  registerModel(model: AssetModel): void {
    const compiled = compileModel(model);
    this.#models.set(compiled.name, compiled);
    this.#modelSources.set(compiled.name, JSON.stringify(model));
  }

  /** True when `model` is exactly the definition registered under its name. */
  isRegistered(model: AssetModel): boolean {
    return this.#modelSources.get(model.model.name) === JSON.stringify(model);
  }

  /** Roll back template assets, models, naming counters and RNG on a failed load. */
  loadAtomically<T>(load: () => T): T {
    const models = new Map(this.#models);
    const sources = new Map(this.#modelSources);
    const restoreCounters = this.#idCounters.checkpoint();
    const assets = new Set(this.#assets.keys());
    const stations = new Set(this.lines.stationIds());
    const restoreRng = checkpointRNG(this.rng);
    try {
      return load();
    } catch (error) {
      for (const id of this.#assets.keys()) if (!assets.has(id)) this[removeForTemplate](id);
      for (const id of this.lines.stationIds()) if (!stations.has(id)) this.lines.remove(id);
      restoreCounters();
      this.#models.clear();
      for (const [name, model] of models) this.#models.set(name, model);
      this.#modelSources.clear();
      for (const [name, source] of sources) this.#modelSources.set(name, source);
      restoreRng();
      throw error;
    }
  }

  /** Retrieve a registered compiled model by name. */
  getModel(name: string): CompiledModel | undefined {
    return this.#models.get(name);
  }

  /** Return all registered models. The map is read-only — use registerModel() to mutate. */
  getModels(): ReadonlyMap<string, CompiledModel> {
    return this.#models;
  }

  /**
   * Spawn new assets from a registered model.
   * Each asset gets a unique ID, forked RNG, varied parameters, initialized
   * lifecycle, and per-asset generators. Emits "asset:created" for each.
   *
   * @param modelName - Must be previously registered via registerModel().
   * @param count - Number of assets to spawn.
   * @param options - Variation, UNS base path, parameter overrides, starting hours.
   * @throws Error if the model is not registered.
   */
  spawn(modelName: string, count: number, options?: SpawnOptions): AssetNode[] {
    const compiled = this.#checkSpawnRequest(modelName, count, options);

    validateInputBindings(modelName, compiled, options?.inputBindings);

    for (const [name, value] of Object.entries(options?.parameterOverrides ?? {})) {
      const definition = compiled.parameters?.[name];
      if (!isNumericParameterDefinition(definition)) continue;
      const allowed = numericOverrideError(definition, value);
      if (allowed)
        throw new MiravoError(
          `spawn("${modelName}"): invalid ${name}=${value}; expected ${allowed}.`,
          `Set "${name}" ${isBoundRangePhrase(allowed) ? allowed : `to ${allowed}`}.`,
        );
    }

    if (options?.parameterOverrides) {
      const parameterDefs = compiled.parameters ?? {};
      const definedParams = new Set(Object.keys(parameterDefs));
      const numericParams = new Set(
        Object.entries(parameterDefs)
          .filter(([, parameter]) => isNumericParameterDefinition(parameter))
          .map(([name]) => name),
      );

      const overrideKeys = Object.keys(options.parameterOverrides);
      const unknownKeys = overrideKeys.filter((key) => !definedParams.has(key));
      if (unknownKeys.length > 0) {
        this.bus.emit("engine:error", {
          error: new MiravoError(
            `spawn("${modelName}"): unknown parameterOverrides key(s): ${unknownKeys.map((k) => `"${k}"`).join(", ")}.`,
            `Valid parameter names for model "${modelName}": ${definedParams.size > 0 ? [...definedParams].map((k) => `"${k}"`).join(", ") : "(none defined)"}. Remove unknown keys or correct the spelling.`,
          ),
          context: `spawn:unknown-parameter model="${modelName}"`,
        });
      }

      const nonNumericKeys = overrideKeys.filter(
        (key) => definedParams.has(key) && !numericParams.has(key),
      );
      if (nonNumericKeys.length > 0) {
        this.bus.emit("engine:error", {
          error: new MiravoError(
            `spawn("${modelName}"): non-numeric parameterOverrides key(s): ${nonNumericKeys.map((k) => `"${k}"`).join(", ")}.`,
            `Only numeric parameters can be overridden at runtime. Valid numeric parameters for model "${modelName}": ${numericParams.size > 0 ? [...numericParams].map((k) => `"${k}"`).join(", ") : "(none defined)"}.`,
          ),
          context: `spawn:non-numeric-parameter-override model="${modelName}"`,
        });
      }
    }

    const maintenance = validateMaintenanceOption(modelName, compiled, options?.maintenance);

    const explicitPrefix = options?.assetPrefix?.trim();
    if (explicitPrefix !== undefined) {
      validateAssetNameOption(explicitPrefix, "assetPrefix");
    }
    const generatedPrefix = explicitPrefix ?? this.#idCounters.autoPrefix(modelName);
    const spawned: AssetNode[] = [];

    for (let i = 0; i < count; i++) {
      const id =
        options?.assetName !== undefined
          ? buildExplicitAssetName(options.assetName)
          : buildGeneratedAssetName(generatedPrefix, this.#idCounters.next(generatedPrefix));
      if (this.#assets.has(id)) throw duplicateAssetIdError(id, modelName, options?.assetName);
      if (options?.assetName === undefined) this.#idCounters.consume(id, options?.templateId);

      const assetRng = forkAssetRng(this.rng, id, this.lines.isStation(id));
      this.#assetRngs.set(id, assetRng);

      const parameters = Object.create(null) as Record<string, number | string | boolean>;
      if (compiled.parameters) {
        const variation = options?.variation ?? 0;
        for (const [paramName, paramDef] of Object.entries(compiled.parameters)) {
          if (isNumericParameterDefinition(paramDef)) {
            const baseValue = paramDef.default;
            const override = options?.parameterOverrides?.[paramName];
            if (override !== undefined) {
              parameters[paramName] = paramDef.type === "int" ? Math.trunc(override) : override;
            } else if (variation > 0) {
              const delta = baseValue * variation * (assetRng.next() * 2 - 1);
              const varied = Math.max(
                paramDef.min ?? -Infinity,
                Math.min(paramDef.max ?? Infinity, baseValue + delta),
              );
              parameters[paramName] = paramDef.type === "int" ? Math.round(varied) : varied;
            } else {
              parameters[paramName] = baseValue;
            }
          } else {
            parameters[paramName] = paramDef.default;
          }
        }
      }

      const browseName = options?.browseName ?? id;
      const browsePath = options?.unsBasePath
        ? [...options.unsBasePath.split("/"), browseName]
        : [browseName];

      const members = buildMemberDefaults(compiled.members, parameters);

      const node: AssetNode = {
        id,
        assetType: compiled.name,
        modelNamespace: compiled.namespace,
        displayName: options?.displayName ?? id,
        browsePath,
        protocolScope: options?.protocolScope,
        memberDefs: this.lines.memberDefsFor(id, compiled.memberDefs),
        methodDefs: compiled.methodDefs,
        templateId: options?.templateId,
        randomFaults: this.#randomFaultsFor(options?.templateId),
        inputBindings: resolveBindings(compiled.name, compiled.inputs, options?.inputBindings),
        display: resolveDisplay(compiled.display),
        templateBindings: options?.inputBindings,
        members,
        parameters,
        operatingHours: options?.startingHours ?? 0,
        lifecycleStage: "new",
        activeFaults: new Set(),
        previousMembers: new Map(),
        previousProcessValues: new Map(),
      };

      this.#assets.set(id, node);
      this.graph.addNode(node);

      this.lifecycleEngine.initializeAsset(node, compiled.lifecycle, assetRng, maintenance);

      if (node.operatingHours > 0 && compiled.lifecycle) {
        const hours = node.operatingHours;
        node.operatingHours = 0;
        this.lifecycleEngine.advanceLifecycle(node, compiled, hours, this.bus, true);
      }

      this.#assetGenerators.set(
        id,
        createAssetGenerators(compiled, modelName, options?.startingHours ?? 0),
      );

      this.#buildObservationChains(id, compiled);
      this.lines.initializeStation(id);

      this.bus.emit("asset:created", { id, assetType: compiled.name, browsePath });
      spawned.push(node);
    }

    return spawned;
  }

  /** Run a template load with its generated-id counters starting at the given floors. */
  withIdFloors<T>(floors: ReadonlyMap<string, number>, load: () => T): T {
    return this.#idCounters.withFloors(floors, load);
  }

  /**
   * IDs a standalone `spawn` would create right now. Validates like `spawn` but mutates nothing:
   * counters, auto-prefix reservations and the graph stay as they are.
   */
  previewSpawnIds(
    modelName: string,
    count: number,
    options?: Pick<SpawnOptions, "assetName" | "assetPrefix">,
  ): string[] {
    this.#checkSpawnRequest(modelName, count, options);
    const explicitPrefix = options?.assetPrefix?.trim();
    if (explicitPrefix !== undefined) validateAssetNameOption(explicitPrefix, "assetPrefix");
    const prefix = explicitPrefix ?? this.#idCounters.previewAutoPrefix(modelName);
    const first = this.#idCounters.next(prefix);
    const ids = Array.from({ length: count }, (_, i) =>
      options?.assetName !== undefined
        ? buildExplicitAssetName(options.assetName)
        : buildGeneratedAssetName(prefix, first + i),
    );
    const taken = ids.find((id) => this.#assets.has(id));
    if (taken !== undefined) throw duplicateAssetIdError(taken, modelName, options?.assetName);
    return ids;
  }

  #checkSpawnRequest(
    modelName: string,
    count: number,
    options?: Pick<SpawnOptions, "unsBasePath" | "assetName" | "assetPrefix">,
  ) {
    if (!Number.isSafeInteger(count) || count < 1 || count > this.#maxAssetCount) {
      throw new MiravoError(
        `Invalid spawn count for model "${modelName}": ${count}.`,
        `Set count to a safe integer between 1 and ${this.#maxAssetCount}.`,
      );
    }
    if (options?.unsBasePath !== undefined) {
      validateBrowsePathPrefix(options.unsBasePath);
    }
    if (options?.assetName !== undefined && count !== 1) {
      throw new MiravoError(
        `Exact assetName "${options.assetName}" only works with count 1.`,
        "Use count 1 with assetName, or use assetPrefix to generate multiple names.",
      );
    }
    if (options?.assetName !== undefined && options.assetPrefix !== undefined) {
      throw new MiravoError(
        `Cannot combine assetName "${options.assetName}" with assetPrefix "${options.assetPrefix}".`,
        "Choose either one exact name or one generated-name prefix.",
      );
    }

    const compiled = this.#models.get(modelName);
    if (!compiled) {
      throw new MiravoError(
        `Model "${modelName}" not registered.`,
        "Call registerModel() before spawning. Pass a validated model definition from a .asset.yaml file.",
        `spawn("${modelName}")`,
      );
    }
    return compiled;
  }

  /** Set a template's random-fault switch; applies to assets spawned or restored afterwards. */
  setTemplateRandomFaults(templateId: string, enabled: boolean): void {
    if (enabled) this.#templatesWithoutRandomFaults.delete(templateId);
    else this.#templatesWithoutRandomFaults.add(templateId);
  }

  #randomFaultsFor(templateId: string | undefined): boolean | undefined {
    return templateId !== undefined && this.#templatesWithoutRandomFaults.has(templateId)
      ? false
      : undefined;
  }

  /** Reset generated-id counters for one template (on unload), or all of them (on factory reset). */
  resetCounters(templateId?: string): void {
    this.#idCounters.reset(templateId, this.#assets.keys());
  }

  /** Restore an asset with exact persisted identity and runtime state. */
  restoreAsset(snapshot: PersistedAsset): AssetNode {
    const compiled = this.#models.get(snapshot.model);
    if (!compiled) {
      throw new MiravoError(
        `Model "${snapshot.model}" not registered.`,
        "Register the model before restoring persisted assets.",
        `restoreInstance("${snapshot.id}")`,
      );
    }

    if (this.#assets.has(snapshot.id)) {
      throw new DuplicateAssetIdError(
        snapshot.id,
        "Remove the existing asset before restoring persisted state.",
        `restoreInstance("${snapshot.id}")`,
      );
    }

    this.#idCounters.restore(snapshot.id, snapshot.model, snapshot.templateId);

    const assetRng = forkAssetRng(this.rng, snapshot.id, this.lines.isStation(snapshot.id));
    this.#assetRngs.set(snapshot.id, assetRng);

    const parameters = Object.create(null) as Record<string, number | string | boolean>;
    if (compiled.parameters) {
      for (const [paramName, paramDef] of Object.entries(compiled.parameters)) {
        parameters[paramName] = snapshot.parameters[paramName] ?? paramDef.default;
      }
    }

    const members = buildMemberDefaults(compiled.members, parameters);

    const node: AssetNode = {
      id: snapshot.id,
      assetType: compiled.name,
      modelNamespace: compiled.namespace,
      displayName: snapshot.displayName ?? snapshot.id,
      browsePath: [...snapshot.browsePath],
      protocolScope: snapshot.protocolScope,
      memberDefs: this.lines.memberDefsFor(snapshot.id, compiled.memberDefs),
      methodDefs: compiled.methodDefs,
      templateId: snapshot.templateId,
      randomFaults: this.#randomFaultsFor(snapshot.templateId),
      inputBindings: resolveBindings(compiled.name, compiled.inputs, snapshot.inputBindings),
      display: resolveDisplay(compiled.display),
      templateBindings: snapshot.inputBindings,
      members,
      parameters,
      operatingHours: snapshot.operatingHours,
      lifecycleStage: snapshot.lifecycleStage,
      activeFaults: new Set(),
      previousMembers: new Map(),
      previousProcessValues: new Map(),
    };

    this.#assets.set(snapshot.id, node);
    this.graph.addNode(node);

    this.lifecycleEngine.initializeAsset(
      node,
      compiled.lifecycle,
      assetRng,
      snapshot.lifecycleState?.maintenance,
    );
    this.lifecycleEngine.restoreAsset(
      node,
      compiled,
      snapshot.operatingHours,
      snapshot.lifecycleStage,
      snapshot.lifecycleState,
    );
    this.faultEngine.restoreFaultState(node, compiled, snapshot.faultState);

    this.#assetGenerators.set(
      snapshot.id,
      createAssetGenerators(compiled, snapshot.model, snapshot.operatingHours),
    );

    this.#buildObservationChains(snapshot.id, compiled);
    if (snapshot.observationState) {
      const chains = this.#observationChains.get(snapshot.id);
      if (chains) {
        for (const [memberName, chain] of chains) {
          const memberState = snapshot.observationState[memberName];
          if (memberState) {
            chain.restore(memberState as Record<string, Record<string, unknown>>);
          }
        }
      }
    }

    this.lines.initializeStation(snapshot.id);
    this.bus.emit("asset:created", {
      id: snapshot.id,
      assetType: compiled.name,
      browsePath: [...snapshot.browsePath],
    });

    return node;
  }

  /**
   * Remove a running asset and clean up all associated state:
   * graph node, lifecycle tracking, fault tracking, generators, and RNG.
   * Emits "asset:removed". No-op if the asset doesn't exist.
   */
  remove(id: string): void {
    if (!this.#assets.has(id)) return;
    const flow = this.lines.poweredFlow(id);
    if (flow)
      throw new MiravoError(
        `Asset '${id}' is the feeder for flow '${flow}'.`,
        "Unload its template to remove the flow.",
      );
    this[removeForTemplate](id);
  }

  [removeForTemplate](id: string): void {
    if (!this.#assets.has(id)) return;

    this.graph.removeNode(id);
    this.lifecycleEngine.removeAsset(id);
    this.faultEngine.removeAsset(id);
    this.#assetGenerators.delete(id);
    this.#observationChains.delete(id);
    this.#assetRngs.delete(id);
    this.#memberOverrides.delete(id);
    this.#assets.delete(id);

    this.bus.emit("asset:removed", { id });
  }

  /** Manually trigger a named fault on a running asset. No-op if asset or fault not found. */
  triggerFault(assetId: string, faultName: string, gradual = false): FaultTriggerResult {
    const asset = this.#assets.get(assetId);
    if (!asset) return "unchanged";

    const model = this.#models.get(asset.assetType);
    const fault = model?.faults?.find((f) => f.name === faultName);
    if (!fault) return "unchanged";

    return this.faultEngine.triggerFault(asset, fault, this.bus, gradual);
  }

  /** Clear an active fault or cancel its precursor. Returns whether either was present. */
  clearFault(assetId: string, faultName: string): boolean {
    const asset = this.#assets.get(assetId);
    if (!asset) return false;

    return this.faultEngine.clearFault(asset, faultName, this.bus);
  }

  /** Clear every active fault and cancel faults still in their precursor phase. No-op if asset not found. */
  clearAllFaults(assetId: string): void {
    const asset = this.#assets.get(assetId);
    if (!asset) return;

    for (const faultName of [...asset.activeFaults]) {
      this.faultEngine.clearFault(asset, faultName, this.bus);
    }
    this.faultEngine.cancelPrecursors(asset);
  }

  /**
   * Service an asset: restore its lifecycle stage (see LifecycleEngine.maintain) and, unless
   * `clearFaults` is false, clear active faults and cancel pending precursors.
   *
   * @returns false when the asset or its lifecycle is missing, or `stage` is unknown.
   */
  maintainAsset(
    assetId: string,
    options: {
      readonly reason: "manual" | "scheduled";
      readonly stage?: string | undefined;
      readonly clearFaults?: boolean | undefined;
    },
  ): boolean {
    const asset = this.#assets.get(assetId);
    const model = asset && this.#models.get(asset.assetType);
    if (!asset || !model) return false;

    if (!this.lifecycleEngine.maintain(asset, model, this.bus, options.reason, options.stage)) {
      return false;
    }
    if (options.clearFaults ?? true) this.clearAllFaults(assetId);
    return true;
  }

  /** Restart members' generators from their initial state, e.g. a new tool's wear after a tool change. */
  resetMembers(assetId: string, memberNames: readonly string[], timestamp = this.lines.now): void {
    const generators = this.#assetGenerators.get(assetId);
    const asset = this.#assets.get(assetId);
    const model = asset && this.#models.get(asset.assetType);
    if (!generators || !model || !asset) return;
    const hasProcessHistory = asset.previousProcessValues.size > 0;
    for (const name of memberNames) {
      const member = model.membersByName.get(name);
      if (!member?.generator) continue;
      const config = member.generator;
      const sample = asset.members.get(name);
      const writable = sample && this.getMemberOverride(assetId, name) === undefined;
      if (!("initial_value" in config) || config.initial_value === undefined) {
        generators.set(name, createGenerator(config, model.name, name));
        if (writable) {
          asset.members.set(name, { ...sample, timestamp, quality: "uncertain" });
          asset.previousProcessValues.delete(name);
        }
        continue;
      }
      try {
        const parameters: Record<string, number> = {};
        for (const [key, value] of Object.entries(asset.parameters))
          if (typeof value === "number") parameters[key] = value;
        const resolve = (v: number | string) => resolveParamRef(v, parameters, model.name);
        let initial = resolve(config.initial_value);
        if (
          config.type === "integrator" &&
          config.wrap &&
          config.wrap_at &&
          initial >= config.wrap_at
        )
          initial %= config.wrap_at;
        if ("min" in config && "max" in config)
          initial = clampValue(
            initial,
            config.min === null ? null : resolve(config.min),
            config.max === null ? null : resolve(config.max),
          );
        const process = coerceToDataType(initial, member.dataType);
        if (typeof process !== "number" || !Number.isFinite(process))
          throw new MiravoError(
            `Invalid reset value for ${assetId}.${name}.`,
            "Use a finite initial_value and bounds.",
          );
        generators.set(
          name,
          createGenerator({ ...config, initial_value: initial }, model.name, name),
        );
        if (!writable) continue;
        if (hasProcessHistory) asset.previousProcessValues.set(name, process);
        const observations = this.#observationChains.get(assetId)?.get(name)?.serialize();
        if (
          member.observationEffects?.some(
            (effect, i) => effect.type === "gap" && observations?.[i]?.["active"] === true,
          )
        ) {
          asset.members.set(name, { ...sample, quality: "bad" });
          continue;
        }
        const quality = this.faultEngine.getFaultQuality(name, asset, model);
        const value = member.euRange
          ? coerceToDataType(clampValue(process, ...member.euRange), member.dataType)
          : process;
        asset.members.set(name, { ...sample, timestamp, value, quality });
        asset.previousMembers.set(name, value);
      } catch (error) {
        generators.set(name, createGenerator(config, model.name, name));
        if (writable) {
          asset.members.set(name, { ...sample, timestamp, quality: "bad" });
          asset.previousProcessValues.delete(name);
        }
        this.bus.emit("engine:error", {
          error: error instanceof Error ? error : new Error(String(error)),
          context: `Resetting ${assetId}.${name}`,
        });
      }
    }
  }

  /** Override a parameter value on a running asset. Takes effect on the next tick. */
  setParameter(assetId: string, param: string, value: number): MemberWriteResult {
    return this.setParametersAtomic(assetId, [{ parameter: param, value }]);
  }

  /** Apply multiple parameter writes atomically after validating the full batch. */
  setParametersAtomic(
    assetId: string,
    writes: readonly Readonly<{ parameter: string; value: number }>[],
  ): MemberWriteResult {
    const resolved: Array<{ asset: AssetNode; parameter: string; value: number }> = [];
    for (const write of writes) {
      const validation = this.#writers.validateParameterWrite(
        assetId,
        write.parameter,
        write.value,
      );
      if (!validation.success || validation.normalizedValue === undefined || !validation.asset) {
        return {
          success: false,
          reason: validation.reason ?? "not-found",
          message: validation.error?.message ?? "Parameter write rejected.",
          fix: validation.error?.fix ?? "Check the asset ID and parameter definition.",
        };
      }
      resolved.push({
        asset: validation.asset,
        parameter: write.parameter,
        value: validation.normalizedValue,
      });
    }

    const firstWrite = resolved[0];
    if (!firstWrite) {
      return { success: true };
    }

    this.#writers.applyParameterWrites(
      firstWrite.asset,
      resolved.map((write) => ({
        parameter: write.parameter,
        value: write.value,
      })),
    );
    this.bus.emit("runtime:changed", { assetId });
    return { success: true };
  }

  /** Override a writable member value on a running asset. Takes effect immediately and persists across ticks. */
  setMemberValue(assetId: string, memberName: string, value: MemberScalar): boolean {
    return this.writeMember(assetId, memberName, value).success;
  }

  /** Same as `setMemberValue` but reports why a rejected write failed, so protocol adapters can map it. */
  writeMember(assetId: string, memberName: string, value: MemberScalar): MemberWriteResult {
    return this.setMembersAtomic(assetId, [{ member: memberName, value }]);
  }

  /** Apply multiple member writes atomically after validating the full batch. */
  setMembersAtomic(
    assetId: string,
    writes: readonly Readonly<{ member: string; value: MemberScalar }>[],
  ): MemberWriteResult {
    const resolved: Array<{ asset: AssetNode; member: string; value: MemberScalar }> = [];
    for (const write of writes) {
      const validation = this.#writers.validateMemberWrite(assetId, write.member, write.value);
      if (!validation.success || validation.normalizedValue === undefined || !validation.asset) {
        return {
          success: false,
          reason: validation.reason ?? "not-found",
          message: validation.error?.message ?? "Member write rejected.",
          fix: validation.error?.fix ?? "Check the asset ID and member name.",
        };
      }
      resolved.push({
        asset: validation.asset,
        member: write.member,
        value: validation.normalizedValue,
      });
    }

    for (const write of resolved) {
      this.#writers.applyMemberWrite(write.asset, write.member, write.value);
    }
    if (resolved.length > 0) this.bus.emit("runtime:changed", { assetId });
    return { success: true };
  }

  getMemberOverride(assetId: string, memberName: string): MemberScalar | undefined {
    return this.#memberOverrides.get(assetId)?.get(memberName);
  }

  getMemberOverridesSnapshot(assetId: string): ReadonlyMap<string, MemberScalar> {
    return this.#writers.getMemberOverridesSnapshot(assetId);
  }

  getAsset(id: string): AssetNode | undefined {
    return this.#assets.get(id);
  }

  hasAsset(id: string): boolean {
    return this.#assets.has(id);
  }

  /** Full ids `id` names: itself when loaded, else assets whose template wrote it as their id. */
  assetIdCandidates(id: string): readonly string[] {
    if (this.#assets.has(id)) return [id];
    const candidates: string[] = [];
    for (const asset of this.#assets.values())
      if (asset.templateId !== undefined && asset.id === `${asset.templateId}-${id}`)
        candidates.push(asset.id);
    return candidates;
  }

  getAssets(): ReadonlyMap<string, AssetNode> {
    return this.#assets;
  }

  getAssetRng(id: string): SeededRNG | undefined {
    return this.#assetRngs.get(id);
  }

  getGenerators(id: string): ReadonlyMap<string, Generator> | undefined {
    return this.#assetGenerators.get(id);
  }

  getObservationChains(id: string): ReadonlyMap<string, ObservationChain> | undefined {
    return this.#observationChains.get(id);
  }

  #buildObservationChains(assetId: string, model: CompiledModel): void {
    const chains = new Map<string, ObservationChain>();
    for (const member of model.members) {
      if (member.observationEffects && member.observationEffects.length > 0) {
        chains.set(
          member.name,
          createObservationChain(member.observationEffects, member.euRange, member.name),
        );
      }
    }
    if (chains.size > 0) {
      this.#observationChains.set(assetId, chains);
    }
  }

  getAssetCount(): number {
    return this.#assets.size;
  }

  serializeLifecycleState(assetId: string): PersistedLifecycleState | undefined {
    return this.lifecycleEngine.serializeAsset(assetId);
  }

  serializeFaultStates(assetId: string): Record<string, FaultState> {
    return this.faultEngine.serializeFaultStates(assetId);
  }
}

export { deriveAssetPrefix } from "@miravo/shared";
export { AssetRuntime };

function createAssetGenerators(
  compiled: CompiledModel,
  modelName: string,
  operatingHours: number,
): Map<string, Generator> {
  const generators = new Map<string, Generator>();
  const hoursMember = compiled.lifecycle?.hours_member;
  for (const member of compiled.evaluableMembers) {
    if (!member.generator) continue;
    const config =
      member.name === hoursMember &&
      operatingHours > 0 &&
      member.generator.type === "integrator" &&
      typeof member.generator.initial_value === "number"
        ? { ...member.generator, initial_value: member.generator.initial_value + operatingHours }
        : member.generator;
    generators.set(member.name, createGenerator(config, modelName, member.name));
  }
  return generators;
}
