import type { CatalogTemplate } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { EyeIcon, LayoutDashboardIcon, PlayIcon, RocketIcon, SearchIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { QueryFetchError } from "@/components/query-fetch-error";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { TemplateInspectSheet } from "@/components/template-inspect-sheet";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import {
  BLUEPRINT_INSPECT_BUTTON_CLASS,
  BLUEPRINT_PRIMARY_CARD_SHELL,
  CATALOG_TEMPLATE_CARD_SHELL,
} from "@/lib/blueprint-card-classes";
import { getSourceBadgeClass, getSourceLabel, normalizeSource } from "@/lib/catalog-source";
import { CatalogTemplateGlyph } from "@/lib/catalog-template-icons";
import { formatKebabCase } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const TEMPLATE_SOURCES = ["builtin", "personal"] as const;
type TemplateSource = (typeof TEMPLATE_SOURCES)[number];
type SourceFilter = "all" | TemplateSource;

function CatalogPage() {
  const [filter, setFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [launching, setLaunching] = useState<string | null>(null);
  const [launchConfirmId, setLaunchConfirmId] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState<CatalogTemplate | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const commandMutation = useEngineCommandMutation();
  const navigate = useNavigate();
  const loadedTemplates = useEngineStore((s) => s.templates);
  const loadedIds = useMemo(
    () => new Set(loadedTemplates.map((t) => t.templateId)),
    [loadedTemplates],
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      filterRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const templatesQuery = useQuery({
    queryKey: queryKeys.catalog.templates(),
    queryFn: () => fetchJSON<CatalogTemplate[]>("/catalog/templates", AdminRoutes.catalogTemplates),
  });
  const templates = templatesQuery.data ?? [];
  const launchTemplate =
    launchConfirmId === null ? null : (templates.find((t) => t.id === launchConfirmId) ?? null);
  const catalogLoading = templatesQuery.isPending && !templatesQuery.data;
  const catalogFatalError = templatesQuery.isError && !templatesQuery.data;
  const catalogStaleWarning = templatesQuery.isError && !!templatesQuery.data;
  const catalogErrorMessage = getErrorMessage(templatesQuery.error, "Failed to load templates.");

  const handleInspect = useCallback((template: CatalogTemplate) => {
    setInspecting(template);
  }, []);

  const handleLaunchConfirm = useCallback((id: string) => {
    setLaunchConfirmId(id);
  }, []);

  const handleLaunch = async (templateId: string): Promise<boolean> => {
    setLaunching(templateId);
    try {
      await commandMutation.mutateAsync({ type: "loadTemplate", templatePath: templateId });
      toast("Next: connect a client");
      void navigate(`/?highlight=${encodeURIComponent(templateId)}`);
      return true;
    } catch {
      return false;
    } finally {
      setLaunching(null);
    }
  };

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = { all: templates.length };
    for (const source of TEMPLATE_SOURCES) counts[source] = 0;
    for (const t of templates) {
      const key = normalizeSource(t.source);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [templates]);

  const normalizedFilter = filter.toLowerCase();
  const filtered = templates
    .filter((t) => sourceFilter === "all" || normalizeSource(t.source) === sourceFilter)
    .filter((t) =>
      normalizedFilter
        ? t.name.toLowerCase().includes(normalizedFilter) ||
          t.id.toLowerCase().includes(normalizedFilter) ||
          (t.description?.toLowerCase().includes(normalizedFilter) ?? false)
        : true,
    );

  return (
    <div className="@container/templates mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Template Catalog</h1>
          <Badge variant="outline" className="text-xs">
            {catalogFatalError ? (
              <span className="text-destructive">Unavailable</span>
            ) : catalogLoading && templates.length === 0 ? (
              <>Loading...</>
            ) : (
              <>{new Set(templates.map((t) => t.id)).size} templates</>
            )}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Choose a template to launch a realistic industrial system. Each template includes
          pre-configured asset models with realistic physics, lifecycle degradation, and fault
          modes.
        </p>
      </div>

      {catalogFatalError && (
        <QueryFetchError
          message={catalogErrorMessage}
          onRetry={() => void templatesQuery.refetch()}
          isRetrying={templatesQuery.isFetching}
        />
      )}

      {catalogStaleWarning && (
        <QueryFetchError
          message={`${catalogErrorMessage} Showing cached templates.`}
          onRetry={() => void templatesQuery.refetch()}
          isRetrying={templatesQuery.isFetching}
        />
      )}

      {!catalogFatalError && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative max-w-xs flex-1 min-w-[14rem]">
            <SearchIcon className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              ref={filterRef}
              placeholder="Filter templates..."
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="pl-9 pr-7"
            />
            {!filter && (
              <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-[var(--miravo-radius-tight)] border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
                /
              </kbd>
            )}
          </div>
          <SourceFilterRow value={sourceFilter} counts={sourceCounts} onChange={setSourceFilter} />
        </div>
      )}

      <div
        className="grid grid-cols-1 gap-4 @[720px]/templates:grid-cols-2"
        aria-busy={catalogLoading && !catalogFatalError}
      >
        {catalogFatalError ? null : (
          <>
            <AnimatePresence>
              {filtered.map((t, i) => (
                <motion.div
                  key={`${t.source}:${t.id}`}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
                  transition={{ type: "spring", stiffness: 380, damping: 30, delay: i * 0.04 }}
                  className="grid"
                >
                  <TemplateCard
                    template={t}
                    launching={launching === t.id}
                    loaded={loadedIds.has(t.id)}
                    onInspect={handleInspect}
                    onLaunch={handleLaunchConfirm}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
            {filtered.length === 0 && templates.length > 0 && (
              <p className="col-span-full py-8 text-center text-sm text-muted-foreground">
                No templates match the current filters.
              </p>
            )}
          </>
        )}
      </div>

      {templates.length > 0 && (
        <div className={cn(BLUEPRINT_PRIMARY_CARD_SHELL, "p-0")}>
          <div className="community-teaser relative overflow-hidden rounded-[inherit]">
            <div className="relative z-10 mx-auto max-w-3xl px-5 py-10 sm:px-10 sm:py-12">
              <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]">
                <div className="order-2 flex min-w-0 flex-col gap-4 lg:order-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <p className="blueprint-title text-primary">Future channel</p>
                    <span className="blueprint-stat text-[10px] text-muted-foreground">
                      MIRAVO_REGISTRY · NOT_CONNECTED
                    </span>
                  </div>
                  <h2 className="font-heading text-xl font-semibold tracking-tight sm:text-2xl">
                    Community Templates
                  </h2>
                  <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
                    Share your industrial templates with the Miravo community. Publish custom
                    templates, discover configurations from other engineers, and fork them as your
                    starting point.
                  </p>
                  <div>
                    <Badge
                      variant="outline"
                      className="community-teaser-soon border-primary/35 bg-primary/5 text-[10px] text-primary"
                    >
                      Coming Soon
                    </Badge>
                  </div>
                </div>

                <div className="order-1 flex justify-center lg:order-2 lg:justify-end">
                  <div
                    className="community-teaser-module relative flex w-full max-w-[14rem] flex-col items-center justify-center gap-3 border border-primary/15 bg-muted/15 py-8 sm:max-w-[15.5rem] sm:py-10"
                    aria-hidden
                  >
                    <div className="community-teaser-icon-ring relative z-[1] flex size-[4.25rem] items-center justify-center rounded-[var(--miravo-radius-tight)] border border-primary/35 bg-gradient-to-br from-primary/18 to-primary/5">
                      <RocketIcon className="size-9 text-primary" aria-hidden />
                    </div>
                    <span className="blueprint-stat relative z-[1] text-[9px] tracking-[0.18em] text-muted-foreground">
                      AWAITING SIGNAL
                    </span>
                    <span className="blueprint-stat relative z-[1] text-[9px] text-muted-foreground">
                      Uplink idle
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <Dialog
        open={launchConfirmId !== null}
        onOpenChange={(open) => {
          if (!open) setLaunchConfirmId(null);
        }}
      >
        <DialogContent className="min-w-0 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Launch template?</DialogTitle>
            <DialogDescription>
              {launchTemplate !== null && (
                <>
                  This loads{" "}
                  <span className="font-medium text-foreground">
                    {formatKebabCase(launchTemplate.name)}
                  </span>{" "}
                  into the running factory.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <RuntimeCommandNotice />
          <DialogFooter>
            <Button
              variant="outline"
              disabled={launching !== null}
              onClick={() => setLaunchConfirmId(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={commandMutation.isDisabled || launching !== null || launchTemplate === null}
              onClick={async () => {
                if (launchTemplate === null) return;
                const ok = await handleLaunch(launchTemplate.id);
                if (ok) setLaunchConfirmId(null);
              }}
            >
              {launching === launchTemplate?.id ? "Launching..." : "Launch"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TemplateInspectSheet
        templateId={inspecting?.id ?? null}
        onClose={() => setInspecting(null)}
      />
    </div>
  );
}

const TemplateCard = memo(function TemplateCard({
  template: t,
  launching,
  loaded,
  onInspect,
  onLaunch,
}: {
  readonly template: CatalogTemplate;
  readonly launching: boolean;
  readonly loaded: boolean;
  readonly onInspect: (template: CatalogTemplate) => void;
  readonly onLaunch: (id: string) => void;
}) {
  return (
    <div className={cn(CATALOG_TEMPLATE_CARD_SHELL, "flex flex-col gap-4 p-5")}>
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-[var(--miravo-radius-stadium-sm)] bg-primary/10 text-primary">
          <CatalogTemplateGlyph id={t.id} className="size-5" />
        </div>
        <div className="min-w-0 flex flex-col gap-1">
          <span className="font-heading text-sm font-semibold uppercase tracking-wide">
            {formatKebabCase(t.name)}
          </span>
          <p className="line-clamp-3 text-xs leading-relaxed text-foreground/75">
            {t.description ?? "Industrial template."}
          </p>
          <span className="font-mono text-[10px] text-muted-foreground">{t.id}</span>
        </div>
      </div>

      <div className="px-3 py-2">
        <div className="flex flex-wrap gap-1.5">
          {t.models.map((m) => (
            <Badge
              key={m}
              variant="outline"
              className="h-auto min-h-5 rounded-[var(--miravo-radius-tight)] px-1.5 py-0 font-mono text-[10px] font-normal text-primary"
            >
              {m}
            </Badge>
          ))}
        </div>
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-4 font-mono text-[11px] text-muted-foreground">
        <span>
          <span className="text-foreground">{t.assetCount}</span> assets
        </span>
        <span>
          <span className="text-foreground">{t.models.length}</span> models
        </span>
        {t.memberCount > 0 && (
          <span>
            ~<span className="text-foreground">{formatNumber(t.memberCount)}</span> tags/cycle
          </span>
        )}
        {loaded && (
          <Badge
            variant="outline"
            className="ml-auto shrink-0 border-success/40 bg-success/10 font-sans text-[10px] font-medium uppercase tracking-wide text-success"
          >
            Loaded
          </Badge>
        )}
        <Badge
          variant="outline"
          className={cn(
            "shrink-0 font-sans text-[10px] font-medium uppercase tracking-wide",
            !loaded && "ml-auto",
            getSourceBadgeClass(t.source),
          )}
        >
          {getSourceLabel(t.source)}
        </Badge>
      </div>

      <div className="flex items-center gap-2 border-t border-border/30 pt-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onInspect(t)}
          className={BLUEPRINT_INSPECT_BUTTON_CLASS}
        >
          <EyeIcon className="size-3.5" aria-hidden />
          Inspect
        </Button>

        {loaded ? (
          <Link to="/" className={cn(buttonVariants({ size: "sm" }), "ml-auto")}>
            <LayoutDashboardIcon className="mr-1 size-3" aria-hidden />
            Open
          </Link>
        ) : (
          <Button size="sm" className="ml-auto" disabled={launching} onClick={() => onLaunch(t.id)}>
            <PlayIcon className="mr-1 size-3" />
            {launching ? "..." : "Launch"}
          </Button>
        )}
      </div>
    </div>
  );
});

function formatNumber(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function SourceFilterRow({
  value,
  counts,
  onChange,
}: {
  readonly value: SourceFilter;
  readonly counts: Record<string, number>;
  readonly onChange: (value: SourceFilter) => void;
}) {
  const chips: { readonly id: SourceFilter; readonly label: string }[] = [
    { id: "all", label: "All" },
    ...TEMPLATE_SOURCES.map((s) => ({ id: s, label: getSourceLabel(s) })),
  ];
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="radiogroup"
      aria-label="Filter by source"
    >
      {chips.map((chip) => {
        const active = value === chip.id;
        const count = counts[chip.id] ?? 0;
        const disabled = chip.id !== "all" && count === 0;
        return (
          <label
            key={chip.id}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[var(--miravo-radius-pill)] border px-3 text-xs font-medium transition-colors",
              active
                ? "border-primary/60 bg-primary/15 text-primary"
                : "border-border/60 bg-card/30 text-muted-foreground hover:border-border hover:bg-muted/40 hover:text-foreground",
              disabled
                ? "cursor-not-allowed opacity-40 hover:border-border/60 hover:bg-card/30 hover:text-muted-foreground"
                : "cursor-pointer",
            )}
          >
            <input
              type="radio"
              name="catalog-source-filter"
              value={chip.id}
              checked={active}
              disabled={disabled}
              onChange={() => onChange(chip.id)}
              className="sr-only"
            />
            <span>{chip.label}</span>
            <span className="font-mono text-[10px] opacity-70">{count}</span>
          </label>
        );
      })}
    </div>
  );
}

export { CatalogPage };
