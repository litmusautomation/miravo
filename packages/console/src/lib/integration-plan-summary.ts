import type { PlanEntry } from "@/lib/integration-api";

type PlanAction = PlanEntry["action"];

interface PreviewEntry {
  readonly action: PlanAction;
  readonly resourceType: Exclude<PlanEntry["resourceType"], "param-sync">;
  readonly name: string;
  readonly protocol?: string | undefined;
  readonly note?: string | undefined;
  readonly boundDevice?: string | undefined;
}

const UNCHANGED_NOTE = /^\(?unchanged\)?$/i;
const BINDING_DEVICE = /^device=(\S+)/;

function readableNote(entry: PlanEntry): string | undefined {
  const text = entry.blockReason ?? entry.detail;
  if (!text || UNCHANGED_NOTE.test(text)) return undefined;
  return text.replace(/^\((.*)\)$/, "$1");
}

function foldPlanEntries(entries: readonly PlanEntry[]): readonly PreviewEntry[] {
  const syncs = new Map<string, PlanEntry>();
  for (const e of entries) if (e.resourceType === "param-sync") syncs.set(e.name, e);

  const rows: PreviewEntry[] = [];
  const folded = new Set<string>();
  for (const e of entries) {
    if (e.resourceType === "param-sync") continue;
    const sync = e.resourceType === "asset" ? syncs.get(e.name) : undefined;
    if (sync) folded.add(e.name);
    const rebindOnly = sync !== undefined && e.action === "noop" && sync.action !== "noop";
    rows.push({
      action: rebindOnly ? sync.action : e.action,
      resourceType: e.resourceType,
      name: e.name,
      protocol: e.protocol,
      note: rebindOnly ? "device binding changes" : readableNote(e),
      boundDevice: sync?.detail?.match(BINDING_DEVICE)?.[1],
    });
  }
  for (const [name, sync] of syncs) {
    if (folded.has(name)) continue;
    rows.push({
      action: sync.action,
      resourceType: "asset",
      name,
      note: readableNote(sync),
      boundDevice: sync.detail?.match(BINDING_DEVICE)?.[1],
    });
  }
  return rows;
}

function groupByAction(
  entries: readonly PreviewEntry[],
): ReadonlyMap<PlanAction, readonly PreviewEntry[]> {
  const groups = new Map<PlanAction, PreviewEntry[]>();
  for (const e of entries) {
    const list = groups.get(e.action);
    if (list) list.push(e);
    else groups.set(e.action, [e]);
  }
  return groups;
}

function countPlanChanges(entries: readonly PlanEntry[]): number {
  return foldPlanEntries(entries).filter((e) => e.action !== "noop" && e.action !== "blocked")
    .length;
}

export type { PreviewEntry };
export { countPlanChanges, foldPlanEntries, groupByAction };
