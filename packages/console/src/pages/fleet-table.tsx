import { ArrowRightIcon, ArrowUpDown } from "lucide-react";
import { ViewTransition } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { prefetchAssetDetail } from "@/lib/asset-detail-prefetch";
import {
  formatIdentifierDisplay,
  formatKebabCase,
  formatOperatingHours,
  formatSnakeCase,
} from "@/lib/format";
import { preloadRoute } from "@/lib/route-preload";
import { useAssetLabel } from "@/lib/use-asset-label";
import { cn } from "@/lib/utils";
import type { AssetSummary } from "@/stores/engine-store";

type SortKey = "id" | "template" | "model" | "lifecycle" | "hours" | "faults" | "status";
type SortDir = "asc" | "desc";

const LIFECYCLE_HINT =
  "Commissioning → asset is running startup diagnostics. Operating → running normally. Decommissioning → winding down.";

type TemplateNameByAsset = ReadonlyMap<string, string>;

function sortAssets(
  assets: AssetSummary[],
  key: SortKey,
  dir: SortDir,
  templateByAsset: TemplateNameByAsset,
) {
  const m = dir === "asc" ? 1 : -1;
  return [...assets].sort((a, b) => {
    switch (key) {
      case "id":
        return a.id.localeCompare(b.id) * m;
      case "template":
        return (templateByAsset.get(a.id) ?? "").localeCompare(templateByAsset.get(b.id) ?? "") * m;
      case "model":
        return a.model.localeCompare(b.model) * m;
      case "lifecycle":
        return a.lifecycleStage.localeCompare(b.lifecycleStage) * m;
      case "hours":
        return (a.operatingHours - b.operatingHours) * m;
      case "faults":
        return (a.activeFaults.length - b.activeFaults.length) * m;
      case "status": {
        const score = (i: AssetSummary) =>
          i.isQuarantined ? 2 : i.activeFaults.length > 0 ? 1 : 0;
        return (score(a) - score(b)) * m;
      }
      default:
        return 0;
    }
  });
}

type AssetState = "healthy" | "faulted" | "quarantined";

function assetStateOf(inst: AssetSummary): AssetState {
  if (inst.isQuarantined) return "quarantined";
  if (inst.activeFaults.length > 0) return "faulted";
  return "healthy";
}

const STATE_STYLE: Record<
  AssetState,
  { readonly pip: string; readonly ring: string; readonly label: string; readonly help: string }
> = {
  healthy: {
    pip: "bg-success",
    ring: "border-success/40 text-success",
    label: "healthy",
    help: "No active faults, not quarantined.",
  },
  faulted: {
    pip: "bg-warning",
    ring: "border-warning/40 text-warning",
    label: "faulted",
    help: "One or more active faults; asset is still running.",
  },
  quarantined: {
    pip: "bg-destructive",
    ring: "border-destructive/40 text-destructive",
    label: "quarantined",
    help: "Asset isolated from production flows pending review.",
  },
};

function StatusBadge({ state }: { readonly state: AssetState }) {
  const s = STATE_STYLE[state];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex h-5 items-center gap-1.5 rounded-(--miravo-radius-pill) border bg-background/30 px-2 text-[11px] font-medium",
              s.ring,
            )}
          />
        }
      >
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", s.pip)} />
        <span>{formatIdentifierDisplay(s.label)}</span>
      </TooltipTrigger>
      <TooltipContent side="top">{s.help}</TooltipContent>
    </Tooltip>
  );
}

function SortableHead({
  label,
  sortKey,
  subtitle,
  tooltip,
  current,
  direction,
  onSort,
  className,
}: {
  readonly label: string;
  readonly sortKey: SortKey;
  readonly subtitle?: string;
  readonly tooltip?: string;
  readonly current: SortKey;
  readonly direction: SortDir;
  readonly onSort: (key: SortKey) => void;
  readonly className?: string;
}) {
  const isActive = current === sortKey;
  const ariaSort: "ascending" | "descending" | "none" = isActive
    ? direction === "asc"
      ? "ascending"
      : "descending"
    : "none";

  const button = (
    <button
      type="button"
      className="flex items-center gap-1 whitespace-nowrap rounded-(--miravo-radius-tight) text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      onClick={() => onSort(sortKey)}
    >
      <span className="inline-flex items-baseline gap-1">
        <span>{label}</span>
        {subtitle && (
          <span className="text-[10px] font-normal text-muted-foreground">{subtitle}</span>
        )}
      </span>
      <ArrowUpDown
        className={cn("size-3", isActive ? "text-foreground" : "text-muted-foreground")}
        aria-hidden
      />
      <span className="sr-only">
        {isActive
          ? `, sorted ${direction === "asc" ? "ascending" : "descending"}. Click to toggle.`
          : ", click to sort"}
      </span>
    </button>
  );

  return (
    <TableHead className={className} aria-sort={ariaSort}>
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger render={button} />
          <TooltipContent side="top">{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </TableHead>
  );
}

function EmptyState({
  title,
  body,
  action,
}: {
  readonly title: string;
  readonly body: string;
  readonly action?: { readonly label: string; readonly href: string };
}) {
  return (
    <TableRow>
      <TableCell colSpan={8} className="py-10">
        <div className="mx-auto flex max-w-sm flex-col items-center gap-2 text-center">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="text-xs text-muted-foreground">{body}</p>
          {action && (
            <Link
              to={action.href}
              className="mt-1 inline-flex items-center gap-1 rounded-(--miravo-radius-tight) text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {action.label}
              <ArrowRightIcon className="size-3" aria-hidden />
            </Link>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

interface FleetTableProps {
  readonly assets: AssetSummary[];
  readonly state: "connecting" | "empty" | "rows";
  readonly templateByAsset: TemplateNameByAsset;
  readonly sortKey: SortKey;
  readonly sortDir: SortDir;
  readonly onSort: (key: SortKey) => void;
  readonly onOpenAsset: (id: string) => void;
}

function FleetTable({
  assets,
  state,
  templateByAsset,
  sortKey,
  sortDir,
  onSort: handleSort,
  onOpenAsset: openAsset,
}: FleetTableProps) {
  const labelOf = useAssetLabel();
  return (
    <Card className="py-0">
      <CardContent className="p-0 [&_thead_tr_th:last-child]:w-6 [&_thead_tr_th:last-child]:px-1 sm:[&_thead_tr_th:last-child]:w-8 sm:[&_thead_tr_th:last-child]:px-2 [&_tbody_tr_td:last-child]:px-1 sm:[&_tbody_tr_td:last-child]:px-2">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead
                label="Asset"
                sortKey="id"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
              />
              <SortableHead
                label="Template"
                sortKey="template"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
                className="hidden md:table-cell"
              />
              <SortableHead
                label="Model"
                sortKey="model"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
                className="hidden sm:table-cell"
              />
              <SortableHead
                label="Lifecycle"
                sortKey="lifecycle"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
                tooltip={LIFECYCLE_HINT}
              />
              <SortableHead
                label="Operating age"
                sortKey="hours"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
                tooltip="Cumulative operating hours since the asset started running."
                className="hidden text-right md:table-cell"
              />
              <SortableHead
                label="Faults"
                sortKey="faults"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
                tooltip="Count of active (uncleared) faults on this asset."
              />
              <SortableHead
                label="Status"
                sortKey="status"
                current={sortKey}
                direction={sortDir}
                onSort={handleSort}
              />
              <TableHead>
                <span className="sr-only">Navigate to asset</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "connecting" ? (
              <EmptyState
                title="Connecting to runtime"
                body="Live asset data will appear once the connection is up."
              />
            ) : state === "empty" ? (
              <EmptyState
                title="No running assets"
                body="Start a factory from the Catalog to see assets."
                action={{ label: "Open Catalog", href: "/catalog" }}
              />
            ) : assets.length === 0 ? (
              <EmptyState
                title="No matches"
                body="Adjust filters or clear them to see all assets."
              />
            ) : (
              assets.map((inst) => {
                const state = assetStateOf(inst);
                const { label: displayName, named } = labelOf(inst.id);
                return (
                  <TableRow
                    key={inst.id}
                    tabIndex={0}
                    aria-label={`Open asset ${displayName}`}
                    className={cn(
                      "group cursor-pointer outline-none transition-colors",
                      "focus-visible:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset",
                    )}
                    onClick={() => openAsset(inst.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openAsset(inst.id);
                      }
                    }}
                    onMouseEnter={() => {
                      preloadRoute(`/asset/${inst.id}`);
                      void prefetchAssetDetail(inst.id);
                    }}
                    onFocus={() => {
                      preloadRoute(`/asset/${inst.id}`);
                      void prefetchAssetDetail(inst.id);
                    }}
                  >
                    <TableCell className="text-sm">
                      <ViewTransition name={`asset-${inst.id}`} default="none">
                        <div
                          className="inline-flex max-w-full flex-col rounded-(--miravo-radius-tight) text-left"
                          title={inst.id}
                        >
                          <span className="truncate">{displayName}</span>
                          {named ? (
                            <div className="truncate font-mono text-[10px] text-muted-foreground">
                              {inst.id}
                            </div>
                          ) : null}
                        </div>
                      </ViewTransition>
                    </TableCell>
                    <TableCell className="hidden text-sm text-muted-foreground md:table-cell">
                      {templateByAsset.get(inst.id) ?? "Standalone"}
                    </TableCell>
                    <TableCell className="hidden text-sm sm:table-cell">
                      {formatKebabCase(inst.model)}
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="text-xs">
                        {formatSnakeCase(inst.lifecycleStage)}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden font-mono text-sm md:table-cell">
                      {formatOperatingHours(inst.operatingHours)}
                    </TableCell>
                    <TableCell>
                      {inst.activeFaults.length > 0 ? (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-(--miravo-radius-pill) bg-destructive/15 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-destructive" />
                            }
                          >
                            {inst.activeFaults.length}
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            {inst.activeFaults.slice(0, 4).join(", ")}
                            {inst.activeFaults.length > 4 &&
                              ` + ${inst.activeFaults.length - 4} more`}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          <span className="sr-only">no faults</span>
                          <span aria-hidden>&mdash;</span>
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge state={state} />
                    </TableCell>
                    <TableCell>
                      <ArrowRightIcon
                        className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                        aria-hidden
                      />
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export type { SortDir, SortKey };
export { FleetTable, LIFECYCLE_HINT, sortAssets };
