import { resolve } from "node:path";
import { AssetGraph } from "../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../packages/core/src/asset-runtime.ts";
import { loadTemplate, validateFullTemplate } from "../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../packages/core/src/rng.ts";
import { Scheduler } from "../../packages/core/src/scheduler.ts";

const CONTENT_DIR = resolve(import.meta.dir, "../../packages/content");

export interface TemplateStack {
  readonly graph: AssetGraph;
  readonly runtime: AssetRuntime;
  readonly scheduler: Scheduler;
  readonly errors: Error[];
  readonly read: (assetId: string, member: string) => number;
}

/**
 * Boot a template the way `miravo start` does: validate it (so bad port bindings fail the
 * test), register its models, then spawn each assignment with its parameters and input bindings.
 */
export async function bootTemplate(
  templatePath: string,
  options: {
    readonly seed: number;
    readonly timeMultiplier: number;
    readonly modelDirs?: readonly string[];
  },
): Promise<TemplateStack> {
  const validation = await validateFullTemplate(templatePath, [
    ...(options.modelDirs ?? []),
    resolve(CONTENT_DIR, "models"),
  ]);
  if (!validation.valid) {
    throw new Error(validation.issues.map((i) => `${i.message} Fix: ${i.fix}`).join("\n"));
  }
  const template = await loadTemplate(templatePath);

  const bus = createEventBus();
  const errors: Error[] = [];
  bus.on("engine:error", (evt) => errors.push(evt.error));
  const graph = new AssetGraph();
  const lifecycle = new LifecycleEngine();
  const faults = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(options.seed), lifecycle, faults);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier: options.timeMultiplier },
    runtime,
    graph,
    lifecycle,
    faults,
    bus,
  );
  for (const model of validation.models.values()) runtime.registerModel(model);
  runtime.lines.configure(template);
  for (const area of template.areas) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        runtime.spawn(assignment.model, assignment.count, {
          ...(assignment.id ? { assetName: assignment.id } : {}),
          variation: assignment.variation,
          ...(assignment.parameters ? { parameterOverrides: assignment.parameters } : {}),
          ...(assignment.starting_hours !== undefined
            ? { startingHours: assignment.starting_hours }
            : {}),
          ...(assignment.inputs ? { inputBindings: assignment.inputs } : {}),
          ...(assignment.maintenance ? { maintenance: assignment.maintenance } : {}),
        });
      }
    }
  }

  const read = (assetId: string, member: string): number => {
    const value = graph.getNode(assetId)?.members.get(member)?.value;
    if (typeof value !== "number") {
      throw new Error(`Expected numeric "${member}" on "${assetId}", got ${String(value)}.`);
    }
    return value;
  };
  return { graph, runtime, scheduler, errors, read };
}

export function builtinTemplatePath(id: string): string {
  return resolve(CONTENT_DIR, "templates", id, `${id}.miravo.yaml`);
}
