import { ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { Fragment, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApplyPlan, PlanEntry } from "@/lib/integration-api";
import { foldPlanEntries, groupByAction, type PreviewEntry } from "@/lib/integration-plan-summary";
import { cn } from "@/lib/utils";

type PlanAction = PlanEntry["action"];
type PlanKind = "apply" | "cleanup";

interface ActionMeta {
  readonly label: string;
  readonly phrase: string;
  readonly dot: string;
  readonly text: string;
}

const ACTION_META: Readonly<Record<PlanAction, ActionMeta>> = {
  create: { label: "Create", phrase: "to create", dot: "bg-success", text: "text-success" },
  update: { label: "Update", phrase: "to update", dot: "bg-info", text: "text-info" },
  replace: { label: "Replace", phrase: "to replace", dot: "bg-chart-2", text: "text-chart-2" },
  delete: { label: "Remove", phrase: "to remove", dot: "bg-destructive", text: "text-destructive" },
  blocked: { label: "Skipped", phrase: "skipped", dot: "bg-warning", text: "text-warning" },
  noop: {
    label: "Unchanged",
    phrase: "unchanged",
    dot: "bg-muted-foreground/40",
    text: "text-muted-foreground",
  },
};

const GROUP_ORDER: readonly PlanAction[] = ["create", "update", "replace", "delete", "noop"];
const CHANGE_ACTIONS: readonly PlanAction[] = ["create", "update", "replace", "delete"];
const OPEN_ALL_THRESHOLD = 6;

const TYPE_LABEL: Readonly<Record<PreviewEntry["resourceType"], readonly [string, string]>> = {
  device: ["device", "devices"],
  model: ["twin model", "twin models"],
  asset: ["twin instance", "twin instances"],
};

function plural(count: number, [one, many]: readonly [string, string]): string {
  return `${count} ${count === 1 ? one : many}`;
}

function byType(
  entries: readonly PreviewEntry[],
): readonly (readonly [PreviewEntry["resourceType"], readonly PreviewEntry[]])[] {
  const groups = new Map<PreviewEntry["resourceType"], PreviewEntry[]>();
  for (const e of entries) {
    const list = groups.get(e.resourceType);
    if (list) list.push(e);
    else groups.set(e.resourceType, [e]);
  }
  return [...groups];
}

function typeBreakdown(entries: readonly PreviewEntry[]): string {
  return byType(entries)
    .map(([type, list]) => plural(list.length, TYPE_LABEL[type]))
    .join(" · ");
}

function entryKey(e: PreviewEntry): string {
  return `${e.action}-${e.resourceType}-${e.name}-${e.protocol ?? ""}`;
}

function formatScope(scope: readonly string[]): string {
  return scope.map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join(", ");
}

function ProportionBar({
  groups,
}: {
  readonly groups: ReadonlyMap<PlanAction, readonly PreviewEntry[]>;
}) {
  const order: readonly PlanAction[] = ["blocked", ...GROUP_ORDER];
  return (
    <div aria-hidden className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full">
      {order.map((action) => {
        const n = groups.get(action)?.length ?? 0;
        return n > 0 ? (
          <span
            key={action}
            className={cn("h-full rounded-full", ACTION_META[action].dot)}
            style={{ flexGrow: n }}
          />
        ) : null;
      })}
    </div>
  );
}

function EntryRow({ entry }: { readonly entry: PreviewEntry }) {
  const { note } = entry;
  return (
    <li className="flex min-w-0 items-baseline gap-2 py-1">
      <span className="min-w-0 truncate font-mono text-[11.5px] text-foreground" title={entry.name}>
        {entry.name}
      </span>
      {entry.protocol ? (
        <span className="shrink-0 rounded-[var(--miravo-radius-tight)] border border-border/60 px-1 font-mono text-[9.5px] uppercase text-muted-foreground">
          {entry.protocol}
        </span>
      ) : null}
      {entry.boundDevice ? (
        <span
          className="shrink-0 font-mono text-[10.5px] text-muted-foreground"
          title="Device this twin instance reads from"
        >
          → {entry.boundDevice}
        </span>
      ) : null}
      {note ? (
        <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={note}>
          {note}
        </span>
      ) : null}
    </li>
  );
}

function ActionGroup({
  action,
  entries,
  open,
  onToggle,
}: {
  readonly action: PlanAction;
  readonly entries: readonly PreviewEntry[];
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const meta = ACTION_META[action];
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="group flex w-full min-w-0 items-center gap-3 rounded-[var(--miravo-radius-tight)] px-2 py-2 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", meta.dot)} />
        <span
          className={cn(
            "w-20 shrink-0 text-sm font-medium",
            action === "noop" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {meta.label}
        </span>
        <span className={cn("w-8 shrink-0 font-mono text-sm tabular-nums", meta.text)}>
          {entries.length}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {typeBreakdown(entries)}
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-200",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? (
        <div className="mb-2 ml-[1.1rem] flex flex-col gap-2 border-l border-border/60 pt-1 pl-[1.9rem]">
          {byType(entries).map(([type, list]) => (
            <div key={type}>
              <p className="text-[10px] uppercase tracking-(--miravo-tracking-eyebrow) text-muted-foreground">
                {TYPE_LABEL[type][1]}
              </p>
              <ul>
                {list.map((e) => (
                  <EntryRow key={entryKey(e)} entry={e} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </li>
  );
}

function SkippedCallout({ entries }: { readonly entries: readonly PreviewEntry[] }) {
  return (
    <div
      role="note"
      className="rounded-[var(--miravo-radius-tight)] border border-warning/30 bg-warning/8 px-3 py-2.5"
    >
      <p className="flex items-center gap-2 text-xs font-medium text-warning">
        <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
        {entries.length} {entries.length === 1 ? "resource is" : "resources are"} skipped
      </p>
      <ul className="mt-1 pl-5.5">
        {entries.map((e) => (
          <EntryRow key={entryKey(e)} entry={e} />
        ))}
      </ul>
    </div>
  );
}

function Headline({
  groups,
  planKind,
}: {
  readonly groups: ReadonlyMap<PlanAction, readonly PreviewEntry[]>;
  readonly planKind: PlanKind;
}) {
  const changes = CHANGE_ACTIONS.filter((a) => (groups.get(a)?.length ?? 0) > 0);
  if (changes.length === 0) {
    return (
      <p className="font-heading text-base font-semibold tracking-tight">
        {planKind === "cleanup" ? "Nothing to remove" : "Nothing to change"}
      </p>
    );
  }
  return (
    <p className="font-heading text-base font-semibold tracking-tight">
      {changes.map((action, i) => (
        <Fragment key={action}>
          {i > 0 ? <span className="mx-1.5 font-normal text-muted-foreground/60">·</span> : null}
          <span className={cn("font-mono tabular-nums", ACTION_META[action].text)}>
            {groups.get(action)?.length}
          </span>{" "}
          <span className="font-normal text-foreground/90">{ACTION_META[action].phrase}</span>
        </Fragment>
      ))}
    </p>
  );
}

function PlanPreview({
  plan,
  planKind = "apply",
}: {
  readonly plan: ApplyPlan;
  readonly planKind?: PlanKind;
}) {
  const rows = foldPlanEntries(plan.entries);
  const groups = groupByAction(rows);
  const changeCount = CHANGE_ACTIONS.reduce((n, a) => n + (groups.get(a)?.length ?? 0), 0);
  const [open, setOpen] = useState<ReadonlySet<PlanAction>>(
    () => new Set(changeCount <= OPEN_ALL_THRESHOLD ? CHANGE_ACTIONS : []),
  );
  const toggle = (action: PlanAction) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return next;
    });
  const skipped = groups.get("blocked") ?? [];
  const unchanged = groups.get("noop")?.length ?? 0;

  return (
    <section
      aria-label="Dry run"
      className="flex flex-col gap-3 rounded-[var(--miravo-radius-stadium-sm)] border border-border/60 bg-background/40 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-[10px] uppercase tracking-(--miravo-tracking-eyebrow) text-muted-foreground">
            {planKind === "cleanup" ? "Expected removals" : "Expected changes"}
            <span className="ml-2 normal-case tracking-normal text-muted-foreground/80">
              dry run · nothing runs until you confirm
            </span>
          </p>
          <Headline groups={groups} planKind={planKind} />
          <p className="font-mono text-[11px] text-muted-foreground">
            {unchanged > 0 ? `${unchanged} already in place · ` : ""}
            {formatScope(plan.scope)}
          </p>
        </div>
      </div>

      {rows.length > 0 ? <ProportionBar groups={groups} /> : null}
      {skipped.length > 0 ? <SkippedCallout entries={skipped} /> : null}

      {rows.length > 0 ? (
        <ul className="-mx-2 flex flex-col">
          {GROUP_ORDER.map((action) => {
            const entries = groups.get(action);
            return entries ? (
              <ActionGroup
                key={action}
                action={action}
                entries={entries}
                open={open.has(action)}
                onToggle={() => toggle(action)}
              />
            ) : null;
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          {planKind === "cleanup"
            ? "No Miravo-managed resources matched this scope on the target."
            : "The target already matches this template."}
        </p>
      )}
    </section>
  );
}

const SKELETON_ROWS = ["a", "b", "c"] as const;

function PlanPreviewSkeleton() {
  return (
    <div
      role="status"
      aria-busy
      aria-label="Loading dry run"
      className="flex flex-col gap-3 rounded-[var(--miravo-radius-stadium-sm)] border border-border/60 bg-background/40 p-4"
    >
      <Skeleton className="h-2.5 w-28" />
      <Skeleton className="h-5 w-56" />
      <Skeleton className="h-3 w-40" />
      <Skeleton className="h-1.5 w-full rounded-full" />
      <div className="flex flex-col gap-2 pt-1">
        {SKELETON_ROWS.map((id) => (
          <Skeleton key={id} className="h-7 w-full" />
        ))}
      </div>
    </div>
  );
}

export { PlanPreview, PlanPreviewSkeleton };
