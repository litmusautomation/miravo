import type { CatalogModel } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import {
  BoxIcon,
  EyeIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  RocketIcon,
  SearchIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModelInspectSheet } from "@/components/model-inspect-sheet";
import { QueryFetchError } from "@/components/query-fetch-error";
import { SpawnDialog } from "@/components/spawn-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import {
  BLUEPRINT_INSPECT_BUTTON_CLASS,
  BLUEPRINT_PRIMARY_CARD_SHELL,
  MODEL_CARD_SHELL,
} from "@/lib/blueprint-card-classes";
import { getSourceBadgeClass, getSourceLabel, normalizeSource } from "@/lib/catalog-source";
import { formatKebabCase } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";

const MODEL_SOURCES = ["builtin", "personal"] as const;
type ModelSource = (typeof MODEL_SOURCES)[number];
type SourceFilter = "all" | ModelSource;

function ModelsPage() {
  const [filter, setFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [spawnConfirmName, setSpawnConfirmName] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);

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

  const modelsQuery = useQuery({
    queryKey: queryKeys.catalog.models(),
    queryFn: () => fetchJSON<CatalogModel[]>("/catalog/models", AdminRoutes.catalogModels),
  });
  const models = modelsQuery.data ?? [];
  const catalogLoading = modelsQuery.isPending && !modelsQuery.data;
  const catalogFatalError = modelsQuery.isError && !modelsQuery.data;
  const catalogStaleWarning = modelsQuery.isError && !!modelsQuery.data;
  const catalogErrorMessage = getErrorMessage(modelsQuery.error, "Failed to load models.");

  const getCount = (name: string) => counts[name] ?? 1;

  const handleCountChange = useCallback((name: string, value: number) => {
    setCounts((prev) => ({ ...prev, [name]: Math.max(1, Math.min(10, value)) }));
  }, []);

  const handleInspect = useCallback((name: string) => {
    setInspecting(name);
  }, []);

  const handleSpawnConfirm = useCallback((name: string) => {
    setSpawnConfirmName(name);
  }, []);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = { all: models.length };
    for (const source of MODEL_SOURCES) counts[source] = 0;
    for (const m of models) {
      const key = normalizeSource(m.source);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }, [models]);

  const normalizedFilter = filter.toLowerCase();
  const filtered = models
    .filter((m) => sourceFilter === "all" || normalizeSource(m.source) === sourceFilter)
    .filter((m) =>
      normalizedFilter
        ? m.name.toLowerCase().includes(normalizedFilter) ||
          (m.description?.toLowerCase().includes(normalizedFilter) ?? false)
        : true,
    );
  return (
    <div className="@container/models mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Asset Model Library
          </h1>
          <Badge variant="outline" className="text-xs">
            {catalogFatalError ? (
              <span className="text-destructive">Unavailable</span>
            ) : catalogLoading && models.length === 0 ? (
              <>Loading...</>
            ) : (
              <>{models.length} models</>
            )}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Canonical asset models with realistic physics, lifecycle degradation, and fault modes.
          Inspect to explore schema, copy YAML, or export.
        </p>
      </div>

      {catalogFatalError && (
        <QueryFetchError
          message={catalogErrorMessage}
          onRetry={() => void modelsQuery.refetch()}
          isRetrying={modelsQuery.isFetching}
        />
      )}

      {catalogStaleWarning && (
        <QueryFetchError
          message={`${catalogErrorMessage} Showing cached models.`}
          onRetry={() => void modelsQuery.refetch()}
          isRetrying={modelsQuery.isFetching}
        />
      )}

      {!catalogFatalError && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative max-w-xs flex-1 min-w-[14rem]">
            <SearchIcon className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              ref={filterRef}
              placeholder="Filter models..."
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
        className="grid grid-cols-1 gap-4 @[720px]/models:grid-cols-2 @[1120px]/models:grid-cols-3"
        aria-busy={catalogLoading && !catalogFatalError}
      >
        {catalogFatalError ? null : (
          <>
            <AnimatePresence>
              {filtered.map((m, i) => (
                <motion.div
                  key={m.name}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
                  transition={{ type: "spring", stiffness: 380, damping: 30, delay: i * 0.04 }}
                  className="grid"
                >
                  <ModelCard
                    model={m}
                    count={getCount(m.name)}
                    onCountChange={handleCountChange}
                    onInspect={handleInspect}
                    onSpawn={handleSpawnConfirm}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
            {filtered.length === 0 && models.length > 0 && (
              <p className="col-span-full py-8 text-center text-sm text-muted-foreground">
                No models match the current filters.
              </p>
            )}
          </>
        )}
      </div>

      {models.length > 0 && (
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
                    Community Models
                  </h2>
                  <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">
                    Publish your custom asset models to the Miravo registry. Discover equipment
                    models from other engineers, fork them, and adapt parameters for your use case.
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

      <SpawnDialog
        modelName={spawnConfirmName}
        count={spawnConfirmName === null ? 1 : getCount(spawnConfirmName)}
        onClose={() => setSpawnConfirmName(null)}
      />

      <ModelInspectSheet modelName={inspecting} onClose={() => setInspecting(null)} />
    </div>
  );
}

const ModelCard = memo(function ModelCard({
  model,
  count,
  onCountChange,
  onInspect,
  onSpawn,
}: {
  readonly model: CatalogModel;
  readonly count: number;
  readonly onCountChange: (name: string, value: number) => void;
  readonly onInspect: (name: string) => void;
  readonly onSpawn: (name: string) => void;
}) {
  return (
    <div className={cn(MODEL_CARD_SHELL, "flex flex-col gap-4 p-5")}>
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-[var(--miravo-radius-stadium-sm)] bg-primary/10 text-primary">
          <BoxIcon className="size-4" />
        </div>
        <div className="min-w-0 flex flex-col gap-0.5">
          <span className="font-heading text-sm font-semibold uppercase tracking-wide">
            {formatKebabCase(model.name)}
          </span>
          {model.description && (
            <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
              {model.description}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
        <StatChip label="mbr" value={model.memberCount} />
        <StatChip label="mth" value={model.methodCount} />
        <StatChip label="flt" value={model.faultCount} />
        {model.hasLifecycle && (
          <span className="flex items-center gap-1 text-primary">
            <span className="text-[10px]">◈</span>
            <span>{model.lifecycleStageCount}-stage</span>
          </span>
        )}
        <Badge
          variant="outline"
          className={cn(
            "ml-auto shrink-0 font-sans text-[10px] font-medium uppercase tracking-wide",
            getSourceBadgeClass(model.source),
          )}
        >
          {getSourceLabel(model.source)}
        </Badge>
      </div>

      <div className="mt-auto flex items-center gap-2 border-t border-border/30 pt-3">
        <div className="flex items-center rounded-[var(--miravo-radius-tight)] border bg-muted/30">
          <Button
            variant="ghost"
            size="icon"
            className="size-7 rounded-none rounded-l-md"
            disabled={count <= 1}
            aria-label="Decrease count"
            onClick={(e) => {
              e.stopPropagation();
              onCountChange(model.name, count - 1);
            }}
          >
            <MinusIcon className="size-3" />
          </Button>
          <span className="flex size-7 items-center justify-center border-x font-mono text-xs">
            {count}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 rounded-none rounded-r-md"
            disabled={count >= 10}
            aria-label="Increase count"
            onClick={(e) => {
              e.stopPropagation();
              onCountChange(model.name, count + 1);
            }}
          >
            <PlusIcon className="size-3" />
          </Button>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onInspect(model.name)}
          className={BLUEPRINT_INSPECT_BUTTON_CLASS}
        >
          <EyeIcon className="size-3.5" aria-hidden />
          Inspect
        </Button>

        <Button size="sm" className="ml-auto" onClick={() => onSpawn(model.name)}>
          <PlayIcon className="mr-1 size-3" />
          Spawn
        </Button>
      </div>
    </div>
  );
});

function StatChip({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <span>
      <span className="text-foreground">{value}</span>{" "}
      <span className="text-muted-foreground">{label}</span>
    </span>
  );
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
    ...MODEL_SOURCES.map((s) => ({ id: s, label: getSourceLabel(s) })),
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
              name="models-source-filter"
              value={chip.id}
              checked={active}
              disabled={disabled}
              onChange={() => onChange(chip.id)}
              className="sr-only"
            />
            <span>{chip.label}</span>
            <span className="font-mono text-[10px] text-foreground">{count}</span>
          </label>
        );
      })}
    </div>
  );
}

export { ModelsPage };
