import type { AssetNode } from "./asset-graph.ts";
import type { SchedulerRuntime } from "./scheduler-helpers.ts";

type PortRuntime = Pick<SchedulerRuntime, "getAssets" | "getModel">;

export const NO_PORTS: ReadonlyMap<string, number> = new Map();

export function resolveInputPorts(
  node: AssetNode,
  runtime: PortRuntime,
): ReadonlyMap<string, number> {
  const inputs = runtime.getModel(node.assetType)?.inputs;
  if (!inputs) return NO_PORTS;
  const nodes = runtime.getAssets();
  const ports = new Map<string, number>();
  for (const [name, definition] of Object.entries(inputs)) {
    let sum: number | undefined;
    for (const binding of node.inputBindings?.[name] ?? []) {
      const source = nodes.get(binding.asset);
      if (!source || source.quarantine) continue;
      let value = source.previousProcessValues.get(binding.member);
      if (value === undefined) {
        const sample = source.members.get(binding.member);
        if (sample?.quality !== "good") continue;
        value = sample.value;
      }
      if (typeof value === "number" && Number.isFinite(value)) sum = (sum ?? 0) + value;
    }
    ports.set(name, sum ?? definition.default);
  }
  return ports;
}

/** Substep phase 1: resolve every asset's ports before any asset is evaluated. */
export function snapshotInputPorts(
  runtime: PortRuntime,
): ReadonlyMap<string, ReadonlyMap<string, number>> {
  const snapshot = new Map<string, ReadonlyMap<string, number>>();
  for (const [assetId, node] of runtime.getAssets()) {
    const ports = resolveInputPorts(node, runtime);
    if (ports.size > 0) snapshot.set(assetId, ports);
  }
  return snapshot;
}
