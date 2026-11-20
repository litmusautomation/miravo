import { useQuery } from "@tanstack/react-query";
import {
  ChevronRightIcon,
  ComponentIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCwIcon,
  ServerIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import {
  ConsolePanel,
  PillLabel,
  StatusPill,
  type StatusPillTone,
} from "@/components/console-panel";
import { type EdgeAction, EdgeApplyDialog } from "@/components/edge-apply-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { IntegrationStreamApi } from "@/hooks/use-integration-stream";
import { BLUEPRINT_INSPECT_BUTTON_CLASS } from "@/lib/blueprint-card-classes";
import { CatalogTemplateGlyph } from "@/lib/catalog-template-icons";
import { deployedSubjects } from "@/lib/deployed-subjects";
import {
  countEdgeCells,
  type EdgeCell,
  edgeCellKey,
  targetDeploymentsQuery,
} from "@/lib/factory-edge-status";
import { formatRelativeTime } from "@/lib/format";
import { fetchAllTargetOperations, type LETarget } from "@/lib/integration-api";
import type { IntegrationSubject } from "@/lib/integration-apply-requests";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const STANDALONE_FOLD_THRESHOLD = 5;

const ROW_CLASS =
  "grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 @lg/deploy:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_6.5rem]";

interface Subject {
  readonly subject: IntegrationSubject;
  readonly label: string;
  /** Secondary mono text (template id). */
  readonly detail?: string | undefined;
}

interface DialogState {
  readonly row: Subject;
  readonly target: LETarget;
  readonly action: EdgeAction;
}

function subjectId(subject: IntegrationSubject): string {
  return subject.kind === "template" ? subject.templateId : subject.assetId;
}

function SubjectLabel({ row }: { readonly row: Subject }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {row.subject.kind === "template" ? (
        <CatalogTemplateGlyph
          id={row.subject.templateId}
          className="size-3.5 shrink-0 text-primary"
        />
      ) : (
        <ComponentIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <div className="min-w-0">
        <div className="truncate text-sm font-medium text-foreground">{row.label}</div>
        {row.detail ? (
          <div className="truncate font-mono text-[10px] text-muted-foreground">{row.detail}</div>
        ) : null}
      </div>
    </div>
  );
}

function RowStatus({
  cell,
  running,
}: {
  readonly cell: EdgeCell | undefined;
  readonly running: boolean;
}) {
  if (running) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-primary">
        <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-primary" />
        Running…
      </span>
    );
  }
  if (!cell || cell.status === "none") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden className="size-1.5 rounded-full border border-muted-foreground/60" />
        Not applied
      </span>
    );
  }
  const applied = cell.status === "applied";
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 text-xs"
      title={cell.error ?? undefined}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", applied ? "bg-success" : "bg-destructive")}
      />
      <span className={applied ? "text-foreground" : "text-destructive"}>
        {applied ? "Applied" : cell.operationType === "cleanup" ? "Clean up failed" : "Failed"}
      </span>
      {cell.completedAt !== undefined ? (
        <span className="font-mono text-[11px] text-muted-foreground">
          {formatRelativeTime(cell.completedAt)}
        </span>
      ) : null}
    </span>
  );
}

interface RowProps {
  readonly row: Subject;
  readonly target: LETarget;
  readonly cell: EdgeCell | undefined;
  readonly running: boolean;
  readonly disabled: boolean;
  readonly indent?: boolean;
  readonly onAction: (action: EdgeAction) => void;
}

function DeploymentRow({ row, target, cell, running, disabled, indent, onAction }: RowProps) {
  const scope = `${row.label} on ${target.label}`;
  const onTarget = cell?.status === "applied" || cell?.status === "failed";
  return (
    <li className={cn(ROW_CLASS, "transition-colors hover:bg-muted/20", indent && "pl-9")}>
      <SubjectLabel row={row} />
      <div className="col-start-1 row-start-2 @lg/deploy:col-start-auto @lg/deploy:row-start-auto">
        <RowStatus cell={cell} running={running} />
        {cell?.status === "failed" && cell.error ? (
          <p className="mt-0.5 line-clamp-1 text-[11px] text-destructive/80">{cell.error}</p>
        ) : null}
      </div>
      <div className="col-start-2 row-span-2 row-start-1 flex items-center justify-end gap-1 @lg/deploy:col-start-auto @lg/deploy:row-span-1 @lg/deploy:row-start-auto">
        {cell?.status === "applied" ? null : (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            aria-label={`${cell?.status === "failed" ? "Retry" : "Apply"} ${scope}`}
            className={BLUEPRINT_INSPECT_BUTTON_CLASS}
            onClick={() => onAction("apply")}
          >
            {cell?.status === "failed" ? "Retry" : "Apply"}
          </Button>
        )}
        {onTarget ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`More actions for ${scope}`}
                  className="text-muted-foreground hover:text-foreground"
                />
              }
            >
              <MoreHorizontalIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuItem className="gap-2 text-xs" onClick={() => onAction("apply")}>
                <RotateCwIcon className="size-3.5 text-muted-foreground" aria-hidden />
                Re-apply
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                className="gap-2 text-xs"
                onClick={() => onAction("cleanup")}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                Clean up
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </li>
  );
}

interface LeftoverRowsProps {
  readonly target: LETarget;
  /** Template and asset ids running in this factory now. */
  readonly running: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onCleanup: (row: Subject) => void;
}

function LeftoverRows({ target, running, disabled, onCleanup }: LeftoverRowsProps) {
  const historyQuery = useQuery({
    queryKey: queryKeys.integrations.operationsForTarget(target.id),
    queryFn: () => fetchAllTargetOperations(target.id),
  });
  const deploymentsQuery = useQuery(targetDeploymentsQuery(target.id));
  const leftovers = deployedSubjects(
    historyQuery.data ?? [],
    target.id,
    deploymentsQuery.data,
  ).filter((s) => !running.has(s.subjectId));
  if (leftovers.length === 0) return null;
  return (
    <>
      <li className="bg-muted/20 px-4 pt-2.5 pb-1.5">
        <p className="text-[10px] uppercase tracking-(--miravo-tracking-eyebrow) text-muted-foreground">
          No longer running
        </p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          Still on {target.label} from an earlier apply. Clean up removes what Miravo created.
        </p>
      </li>
      {leftovers.map((s) => {
        const row: Subject =
          s.kind === "template"
            ? { subject: { kind: "template", templateId: s.subjectId }, label: s.subjectId }
            : {
                subject: { kind: "asset", assetId: s.subjectId, protocol: "modbus" },
                label: s.subjectId,
              };
        return (
          <li key={`${s.kind}:${s.subjectId}`} className={cn(ROW_CLASS, "bg-muted/20")}>
            <SubjectLabel row={row} />
            <span className="col-start-1 row-start-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground @lg/deploy:col-start-auto @lg/deploy:row-start-auto">
              <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/60" />
              Applied
              {s.completedAt !== undefined ? (
                <span className="font-mono text-[11px]">{formatRelativeTime(s.completedAt)}</span>
              ) : null}
            </span>
            <div className="col-start-2 row-span-2 row-start-1 flex justify-end @lg/deploy:col-start-auto @lg/deploy:row-span-1 @lg/deploy:row-start-auto">
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`Clean up ${s.subjectId} on ${target.label}`}
                className="text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
                onClick={() => onCleanup(row)}
              >
                <Trash2Icon className="size-3" aria-hidden />
                Clean up
              </Button>
            </div>
          </li>
        );
      })}
    </>
  );
}

function targetTone(applied: number, failed: number): StatusPillTone {
  if (failed > 0) return "fault";
  return applied > 0 ? "live" : "off";
}

interface TargetCardProps {
  readonly target: LETarget;
  readonly templates: readonly Subject[];
  readonly assets: readonly Subject[];
  readonly running: ReadonlySet<string>;
  readonly cells: ReadonlyMap<string, EdgeCell>;
  readonly stream: IntegrationStreamApi;
  readonly onAction: (row: Subject, target: LETarget, action: EdgeAction) => void;
}

function TargetDeployments({
  target,
  templates,
  assets,
  running: runningIds,
  cells,
  stream,
  onAction,
}: TargetCardProps) {
  const [foldOpen, setFoldOpen] = useState(false);
  const { applied, failed } = countEdgeCells(cells, target.id);
  const running = stream.status === "running";
  const cellOf = (row: Subject) => cells.get(edgeCellKey(row.subject, target.id));
  const folded = assets.length > STANDALONE_FOLD_THRESHOLD;
  const assetsApplied = assets.filter((r) => cellOf(r)?.status === "applied").length;

  const renderRow = (row: Subject, indent = false) => {
    const op = stream.operation;
    const isRunning =
      running &&
      op?.label === subjectId(row.subject) &&
      (op.targetLabel === target.label || op.targetLabel === target.id);
    return (
      <DeploymentRow
        key={`${row.subject.kind}:${row.label}`}
        row={row}
        target={target}
        cell={cellOf(row)}
        running={isRunning}
        disabled={running}
        indent={indent}
        onAction={(action) => onAction(row, target, action)}
      />
    );
  };

  return (
    <ConsolePanel
      icon={ServerIcon}
      title={target.label}
      description={<span className="font-mono text-[11px]">{target.hostname}</span>}
      aside={
        <StatusPill tone={targetTone(applied, failed)}>
          <span className="mr-1.5 font-mono font-semibold tabular-nums text-foreground">
            {applied}
          </span>
          <PillLabel>applied</PillLabel>
          {failed > 0 ? (
            <>
              <span className="mx-1.5 text-muted-foreground/60">·</span>
              <span className="mr-1.5 font-mono font-semibold tabular-nums text-destructive">
                {failed}
              </span>
              <PillLabel>failed</PillLabel>
            </>
          ) : null}
        </StatusPill>
      }
      className="@container/deploy"
      bodyClassName="p-0"
    >
      <ul className="divide-y divide-border/50 py-1">
        {templates.length === 0 && assets.length === 0 ? (
          <li className="px-4 py-3 text-xs text-muted-foreground">
            Nothing is running. Load a template to send it to Litmus Edge.
          </li>
        ) : null}
        {templates.map((row) => renderRow(row))}
        {folded ? (
          <>
            <li className={ROW_CLASS}>
              <button
                type="button"
                onClick={() => setFoldOpen((v) => !v)}
                aria-expanded={foldOpen}
                className="flex min-w-0 items-center gap-2 rounded-[var(--miravo-radius-tight)] text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronRightIcon
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    foldOpen && "rotate-90",
                  )}
                  aria-hidden
                />
                Standalone assets
                <span className="font-mono text-[11px] text-muted-foreground">{assets.length}</span>
              </button>
              <span className="text-xs text-muted-foreground">
                {assetsApplied > 0 ? `${assetsApplied} applied` : "Not applied"}
              </span>
            </li>
            {foldOpen ? assets.map((row) => renderRow(row, true)) : null}
          </>
        ) : (
          assets.map((row) => renderRow(row))
        )}
        <LeftoverRows
          target={target}
          running={runningIds}
          disabled={running}
          onCleanup={(row) => onAction(row, target, "cleanup")}
        />
      </ul>
    </ConsolePanel>
  );
}

interface LitmusEdgeDeploymentsProps {
  readonly targets: readonly LETarget[];
  readonly cells: ReadonlyMap<string, EdgeCell>;
  readonly stream: IntegrationStreamApi;
}

function LitmusEdgeDeployments({ targets, cells, stream }: LitmusEdgeDeploymentsProps) {
  const { templates, assets } = useEngineStore(
    useShallow((s) => ({ templates: s.templates, assets: s.assets })),
  );
  const [dialog, setDialog] = useState<DialogState | null>(null);

  if (targets.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border p-5">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ServerIcon className="size-4 text-muted-foreground" aria-hidden />
          No Litmus Edge target yet
        </div>
        <p className="text-xs text-muted-foreground">
          Add a device with its hostname and an API token. Then apply templates and assets to it
          from here.
        </p>
        <Link to="/integrations" className={buttonVariants({ size: "sm" })}>
          <PlusIcon className="size-3.5" aria-hidden />
          Add target
        </Link>
      </div>
    );
  }

  const owned = new Set(templates.flatMap((t) => t.assetIds));
  const templateRows: readonly Subject[] = templates.map((t) => ({
    subject: { kind: "template", templateId: t.templateId },
    label: t.templateName,
    detail: t.templateId,
  }));
  const assetRows: readonly Subject[] = assets
    .filter((a) => !owned.has(a.id))
    .map((a) => ({ subject: { kind: "asset", assetId: a.id, protocol: "modbus" }, label: a.id }));

  const runningIds = new Set([...templates.map((t) => t.templateId), ...assets.map((a) => a.id)]);

  return (
    <section
      aria-label="Deployments"
      className={cn("grid items-start gap-4", targets.length > 1 && "@5xl/main:grid-cols-2")}
    >
      {targets.map((target) => (
        <TargetDeployments
          key={target.id}
          target={target}
          templates={templateRows}
          assets={assetRows}
          running={runningIds}
          cells={cells}
          stream={stream}
          onAction={(row, t, action) => setDialog({ row, target: t, action })}
        />
      ))}
      {dialog ? (
        <EdgeApplyDialog
          open
          onOpenChange={(open) => !open && setDialog(null)}
          action={dialog.action}
          subject={dialog.row.subject}
          label={dialog.row.label}
          target={dialog.target}
          stream={stream}
        />
      ) : null}
    </section>
  );
}

export { LitmusEdgeDeployments };
