import type { CatalogTemplateDetail, ModelSchema } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, FolderIcon, LayoutGridIcon, ListIcon, SettingsIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { ExportTab } from "@/components/export-tab";
import { QueryFetchError } from "@/components/query-fetch-error";
import { TemplateHierarchyTab } from "@/components/template-hierarchy-tab";
import { TemplateLiveTab } from "@/components/template-live-tab";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { BLUEPRINT_PRIMARY_CARD_SHELL } from "@/lib/blueprint-card-classes";
import { formatCount, formatSlugOrSegmentDisplay } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { useModelSchemas } from "@/lib/model-schemas";
import { queryKeys } from "@/lib/query-keys";

function countAssetsInArea(area: CatalogTemplateDetail["topology"][number]): number {
  return area.lines.reduce(
    (sum, line) => sum + line.assets.reduce((s, assignment) => s + assignment.count, 0),
    0,
  );
}

/** Non-property members = UNS tags emitted per asset. */
function countTagMembersPerModel(schema: ModelSchema): number {
  return Object.values(schema.members).filter((m) => m.kind !== "property").length;
}

function computeTotalTemplateTags(
  detail: CatalogTemplateDetail,
  schemas: ReadonlyMap<string, ModelSchema>,
): number {
  let total = 0;
  for (const area of detail.topology) {
    for (const line of area.lines) {
      for (const assignment of line.assets) {
        const schema = schemas.get(assignment.model);
        const n = schema ? countTagMembersPerModel(schema) : 0;
        total += assignment.count * n;
      }
    }
  }
  return total;
}

interface TemplateInspectSheetProps {
  /** Catalog id of the template to show; `null` closes the sheet. */
  readonly templateId: string | null;
  readonly onClose: () => void;
  /** Links for a running template (e.g. its assets), shown under the title. */
  readonly actions?: ReactNode;
  /** The running template's asset ids and models; adds a Live tab, opened first. */
  readonly live?: { readonly assetIds: readonly string[]; readonly models: readonly string[] };
  /** Title when the catalog has no such template (a template loaded from a path). */
  readonly fallbackTitle?: string;
}

const TAB_TRIGGER_CLASS =
  "min-h-10 px-2 py-1 text-xs text-foreground/82 after:bottom-[-3px] data-active:text-foreground sm:min-h-0 sm:px-2.5 sm:py-1";

function TemplateInspectSheet({
  templateId,
  onClose,
  actions,
  live,
  fallbackTitle,
}: TemplateInspectSheetProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const detailQuery = useQuery({
    queryKey: queryKeys.catalog.templateDetail(templateId ?? ""),
    queryFn: () =>
      fetchJSON<CatalogTemplateDetail>(
        `/catalog/templates/${templateId}`,
        AdminRoutes.catalogTemplateDetail,
      ),
    enabled: templateId !== null,
  });

  const detail = detailQuery.data;
  const loading = detailQuery.isPending && !detail;
  const detailError = detailQuery.isError;
  const detailErrorMessage = getErrorMessage(detailQuery.error, "Failed to load template.");

  const modelNames = detail?.models ?? live?.models ?? [];
  const modelSchemas = useModelSchemas(modelNames);

  const schemaByModel = useMemo(() => {
    const map = new Map<string, ModelSchema>();
    for (const [index, schema] of (modelSchemas.data ?? []).entries()) {
      map.set(modelNames[index] ?? "", schema);
    }
    return map;
  }, [modelNames, modelSchemas.data]);

  const tagTotal = useMemo(
    () => (detail && modelSchemas.data ? computeTotalTemplateTags(detail, schemaByModel) : null),
    [detail, modelSchemas.data, schemaByModel],
  );

  useEffect(() => {
    if (!templateId) {
      return;
    }
    if (detail) {
      setExpanded(new Set(detail.topology.map((a) => a.name)));
    }
  }, [templateId, detail]);

  const toggle = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return (
    <Sheet
      open={templateId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent side="right" className="flex w-full flex-col gap-4 touch-manipulation">
        {loading ? null : detailError && !detail && actions ? (
          <>
            <SheetHeader className="gap-2 pb-0 pe-12">
              <SheetTitle className="font-heading text-base uppercase tracking-wide">
                {fallbackTitle}
              </SheetTitle>
              <div className="flex flex-wrap items-center gap-1">{actions}</div>
            </SheetHeader>
            {live && templateId ? (
              <TemplateLiveTab
                templateId={templateId}
                assetIds={live.assetIds}
                schemas={schemaByModel}
              />
            ) : null}
          </>
        ) : detailError && !detail ? (
          <div className="flex flex-1 flex-col justify-center px-2">
            <QueryFetchError
              message={detailErrorMessage}
              onRetry={() => void detailQuery.refetch()}
              isRetrying={detailQuery.isFetching}
            />
          </div>
        ) : detail ? (
          <motion.div
            key={detail.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18 }}
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <SheetHeader className="gap-1 pb-0 pe-12">
              <SheetTitle className="font-heading text-base uppercase tracking-wide">
                {detail.name}
              </SheetTitle>
              {detail.description && (
                <SheetDescription className="text-xs leading-relaxed text-foreground/88">
                  {detail.description}
                </SheetDescription>
              )}
              {actions ? (
                <div className="flex flex-wrap items-center gap-1 pt-1">{actions}</div>
              ) : null}
            </SheetHeader>

            <Tabs
              defaultValue={live ? "live" : "overview"}
              className="flex min-h-0 flex-1 flex-col gap-1 pt-0"
            >
              <TabsList
                variant="line"
                className="h-8! shrink-0 gap-0.5 border-b-border/60 px-2 py-0.5"
              >
                {live ? (
                  <TabsTrigger value="live" className={TAB_TRIGGER_CLASS}>
                    Live
                  </TabsTrigger>
                ) : null}
                <TabsTrigger value="overview" className={TAB_TRIGGER_CLASS}>
                  Overview
                </TabsTrigger>
                <TabsTrigger value="uns" className={TAB_TRIGGER_CLASS}>
                  UNS
                </TabsTrigger>
                <TabsTrigger value="export" className={TAB_TRIGGER_CLASS}>
                  Export
                </TabsTrigger>
              </TabsList>

              {live ? (
                <TabsContent value="live" className="flex min-h-0 flex-1 flex-col">
                  <TemplateLiveTab
                    templateId={detail.id}
                    assetIds={live.assetIds}
                    schemas={schemaByModel}
                  />
                </TabsContent>
              ) : null}

              <TabsContent value="overview" keepMounted className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col px-3 pt-0">
                  <div className="min-h-0 flex-1 overflow-y-auto pr-2">
                    <div className="flex flex-col gap-2 pb-1 pt-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className="font-mono text-xs">
                          {formatCount(detail.topology.length, "area")}
                        </Badge>
                        <Badge variant="outline" className="font-mono text-xs">
                          {formatCount(detail.assetCount, "asset")}
                        </Badge>
                        <Badge variant="outline" className="font-mono text-xs">
                          {formatCount(detail.models.length, "model")}
                        </Badge>
                        {tagTotal !== null && (
                          <Badge variant="outline" className="font-mono text-xs">
                            {tagTotal} tags
                          </Badge>
                        )}
                        {detail.settings?.tickIntervalMs && (
                          <Badge variant="outline" className="font-mono text-xs">
                            tick {detail.settings.tickIntervalMs}ms
                          </Badge>
                        )}
                        {detail.settings?.timeMultiplier &&
                          detail.settings.timeMultiplier !== 1 && (
                            <Badge variant="outline" className="font-mono text-xs">
                              {detail.settings.timeMultiplier}× speed
                            </Badge>
                          )}
                      </div>

                      {detail.namespace &&
                        (detail.namespace.enterprise ||
                          detail.namespace.site ||
                          detail.namespace.prefix) && (
                          <div className="min-w-0 overflow-hidden rounded-[var(--miravo-radius-tight)] border border-border/60 px-2.5 py-2">
                            <h3 className="font-heading text-xs font-semibold uppercase tracking-[0.12em] text-primary">
                              Namespace
                            </h3>
                            <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                              {detail.namespace.enterprise && (
                                <div className="min-w-0 sm:max-w-[min(100%,16rem)]">
                                  <dt className="font-heading text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                                    Enterprise
                                  </dt>
                                  <dd className="mt-1 font-mono text-xs leading-snug text-foreground [overflow-wrap:anywhere] break-words">
                                    {detail.namespace.enterprise}
                                  </dd>
                                </div>
                              )}
                              {detail.namespace.site && (
                                <div className="min-w-0 sm:max-w-[min(100%,16rem)]">
                                  <dt className="font-heading text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                                    Site
                                  </dt>
                                  <dd className="mt-1 font-mono text-xs leading-snug text-foreground [overflow-wrap:anywhere] break-words">
                                    {detail.namespace.site}
                                  </dd>
                                </div>
                              )}
                              {detail.namespace.prefix && (
                                <div className="min-w-0 sm:col-span-2">
                                  <dt className="font-heading text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground">
                                    Prefix
                                  </dt>
                                  <dd className="mt-1 font-mono text-xs leading-snug text-foreground [overflow-wrap:anywhere] break-words">
                                    {detail.namespace.prefix}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          </div>
                        )}

                      {detail.topology.map((area) => (
                        <CollapsibleArea
                          key={area.name}
                          area={area}
                          expanded={expanded.has(area.name)}
                          onToggle={() => toggle(area.name)}
                        />
                      ))}

                      {detail.settings && (
                        <div className="rounded-[var(--miravo-radius-tight)] border border-border/50 p-2">
                          <div className="mb-1.5 flex items-center gap-1.5 font-heading text-xs font-semibold uppercase tracking-[0.12em] text-warning">
                            <SettingsIcon className="size-3.5" aria-hidden />
                            <span>Settings</span>
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 font-mono text-xs sm:grid-cols-2">
                            <div className="flex flex-col">
                              <span className="text-muted-foreground">tick interval</span>
                              <span className="text-foreground">
                                {detail.settings.tickIntervalMs ?? 1000}ms
                              </span>
                            </div>
                            <div className="flex flex-col">
                              <span className="text-muted-foreground">time multiplier</span>
                              <span className="text-foreground">
                                {detail.settings.timeMultiplier ?? 1}×
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="uns" keepMounted className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col px-3 pt-0">
                  <div className="min-h-0 flex-1 overflow-y-auto pr-2">
                    <div className="pb-1 pt-0.5">
                      <TemplateHierarchyTab detail={detail} />
                    </div>
                  </div>
                </div>
              </TabsContent>

              <TabsContent value="export" keepMounted className="flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col px-3 pt-0">
                  <ExportTab
                    kind="template"
                    id={detail.id}
                    yamlPath={`/catalog/templates/${detail.id}/yaml`}
                    yamlFilename={`${detail.id}.miravo.yaml`}
                  />
                </div>
              </TabsContent>
            </Tabs>
          </motion.div>
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Template not found
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CollapsibleArea({
  area,
  expanded,
  onToggle,
}: {
  readonly area: CatalogTemplateDetail["topology"][number];
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const assetCount = countAssetsInArea(area);

  return (
    <div className={BLUEPRINT_PRIMARY_CARD_SHELL}>
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-1.5 px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-muted/30 touch-manipulation sm:min-h-0 sm:py-1.5"
        onClick={onToggle}
      >
        <FolderIcon className="size-3.5 text-primary" />
        <span className="uppercase tracking-wider text-primary">
          {formatSlugOrSegmentDisplay(area.name)}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Badge variant="secondary" className="text-xs">
            {formatCount(assetCount, "asset")}
          </Badge>
          <Badge variant="secondary" className="text-xs">
            {formatCount(area.lines.length, "line")}
          </Badge>
          <ChevronDownIcon
            className={`size-3 text-muted-foreground transition-transform ${expanded ? "rotate-180" : ""}`}
          />
        </div>
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            key="content"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden"
          >
            <div className="flex flex-col gap-1.5 border-t border-border p-2">
              {area.lines.map((line) => (
                <LineBox key={line.name} line={line} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function LineBox({
  line,
}: {
  readonly line: CatalogTemplateDetail["topology"][number]["lines"][number];
}) {
  return (
    <div className="rounded-[var(--miravo-radius-tight)] border border-border/60 bg-muted/10 p-2">
      <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <ListIcon className="size-3.5" />
        <span title={line.name}>{formatSlugOrSegmentDisplay(line.name)}</span>
        <LayoutGridIcon className="ml-auto size-3.5 text-muted-foreground" />
        <span className="text-muted-foreground">
          {formatCount(
            line.assets.reduce((s, t) => s + t.count, 0),
            "asset",
          )}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {line.assets.map((assignment, index) => (
          <AssetAssignmentRow
            // biome-ignore lint/suspicious/noArrayIndexKey: a line can list the same model and count twice
            key={`${assignment.model}-${assignment.count}-${index}`}
            assignment={assignment}
          />
        ))}
      </div>
    </div>
  );
}

function AssetAssignmentRow({
  assignment,
}: {
  readonly assignment: CatalogTemplateDetail["topology"][number]["lines"][number]["assets"][number];
}) {
  const hasParams = assignment.parameters && Object.keys(assignment.parameters).length > 0;

  return (
    <div className="rounded-[var(--miravo-radius-tight)] border border-border/30 bg-background/50 px-2.5 py-1.5">
      <div className="flex items-center gap-1.5 text-xs">
        <span className="font-mono font-medium text-primary" title={assignment.model}>
          {formatSlugOrSegmentDisplay(assignment.model)}
        </span>
        <Badge variant="secondary" className="shrink-0 px-1 py-0 text-xs">
          ×{assignment.count}
        </Badge>
        {assignment.variation > 0 && (
          <span className="text-muted-foreground">
            ±{(assignment.variation * 100).toFixed(0)}% variation
          </span>
        )}
      </div>
      {hasParams && assignment.parameters && (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 border-t border-border/20 pt-1.5 font-mono text-xs">
          {Object.entries(assignment.parameters).map(([key, val]) => (
            <div key={key} className="flex items-center gap-1">
              <span className="text-muted-foreground">{key}</span>
              <span className="text-foreground">{val}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export { TemplateInspectSheet };
