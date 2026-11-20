import { HelpCircleIcon, XIcon } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import {
  formatKebabCase,
  formatSnakeCase,
  matchesAssetFilter,
  matchesKebabFilter,
} from "@/lib/format";
import { FLEET_STATUS_FILTER_ITEMS } from "@/lib/select-display-items";
import { NAV_FORWARD } from "@/lib/transition-types";
import { useEngineStore } from "@/stores/engine-store";
import { FleetTable, LIFECYCLE_HINT, type SortDir, type SortKey, sortAssets } from "./fleet-table";

type StatusFilter = "" | "healthy" | "faulted" | "quarantined";

const ALL_TEMPLATES_VALUE = "~all";
const STANDALONE_VALUE = "~standalone";

function isStatusFilter(v: string): v is StatusFilter {
  return v === "" || v === "healthy" || v === "faulted" || v === "quarantined";
}

function FactoryAssets() {
  const { assets, templates, connectionState } = useEngineStore(
    useShallow((s) => ({
      assets: s.assets,
      templates: s.templates,
      connectionState: s.connectionState,
    })),
  );

  const [filter, setFilter] = useQueryState("q", parseAsString.withDefault(""));
  const [modelFilter, setModelFilter] = useQueryState("model", parseAsString.withDefault(""));
  const [lifecycleFilter, setLifecycleFilter] = useQueryState(
    "lifecycle",
    parseAsString.withDefault(""),
  );
  const [templateFilter, setTemplateFilter] = useQueryState(
    "template",
    parseAsString.withDefault(""),
  );
  const [standaloneRaw, setStandaloneRaw] = useQueryState(
    "standalone",
    parseAsString.withDefault(""),
  );
  const standaloneFilter = standaloneRaw === "1";
  const [statusFilterRaw, setStatusFilterRaw] = useQueryState(
    "status",
    parseAsString.withDefault(""),
  );
  const statusFilter: StatusFilter = isStatusFilter(statusFilterRaw) ? statusFilterRaw : "";

  const [sortKey, setSortKey] = useState<SortKey>("id");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const filterRef = useRef<HTMLInputElement>(null);
  const transitionNavigate = useTransitionNavigate();

  const [modelSearch, setModelSearch] = useState("");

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

  const handleSort = useCallback(
    (key: SortKey) => {
      if (key === sortKey) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortKey(key);
        setSortDir("asc");
      }
    },
    [sortKey],
  );

  const templateByAsset = useMemo(() => {
    const byAsset = new Map<string, string>();
    for (const template of templates) {
      for (const id of template.assetIds) byAsset.set(id, template.templateName);
    }
    return byAsset;
  }, [templates]);

  const templateFilterItems = useMemo(
    () => [
      { value: ALL_TEMPLATES_VALUE, label: "All templates" },
      { value: STANDALONE_VALUE, label: "Standalone" },
      ...templates.map((t) => ({ value: t.templateId, label: t.templateName })),
    ],
    [templates],
  );

  const modelOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const inst of assets) counts.set(inst.model, (counts.get(inst.model) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [assets]);

  const lifecycleOptions = useMemo(() => {
    const stages = new Set(assets.map((i) => i.lifecycleStage));
    return [...stages].sort();
  }, [assets]);

  const lifecycleFilterItems = useMemo(
    () => [
      { value: "all", label: "All stages" },
      ...lifecycleOptions.map((stage) => ({
        value: stage,
        label: formatSnakeCase(stage),
      })),
    ],
    [lifecycleOptions],
  );

  const filteredModelOptions = useMemo(
    () =>
      modelSearch
        ? modelOptions.filter(([name]) => matchesKebabFilter(name, modelSearch))
        : modelOptions,
    [modelOptions, modelSearch],
  );

  const modelComboValue = useMemo(
    () => (modelFilter ? { value: modelFilter, label: formatKebabCase(modelFilter) } : null),
    [modelFilter],
  );

  const filtered = useMemo(() => {
    let f = assets;
    if (standaloneFilter) {
      f = f.filter((inst) => !templateByAsset.has(inst.id));
    } else if (templateFilter) {
      const owned = new Set(templates.find((t) => t.templateId === templateFilter)?.assetIds);
      f = f.filter((inst) => owned.has(inst.id));
    }
    if (modelFilter) f = f.filter((inst) => inst.model === modelFilter);
    if (lifecycleFilter) f = f.filter((inst) => inst.lifecycleStage === lifecycleFilter);
    if (filter) {
      f = f.filter(
        (inst) => matchesAssetFilter(inst.id, filter) || matchesKebabFilter(inst.model, filter),
      );
    }
    if (statusFilter === "faulted") f = f.filter((inst) => inst.activeFaults.length > 0);
    if (statusFilter === "quarantined") f = f.filter((inst) => inst.isQuarantined);
    if (statusFilter === "healthy")
      f = f.filter((inst) => inst.activeFaults.length === 0 && !inst.isQuarantined);
    return sortAssets(f, sortKey, sortDir, templateByAsset);
  }, [
    assets,
    templates,
    templateByAsset,
    templateFilter,
    standaloneFilter,
    filter,
    statusFilter,
    modelFilter,
    lifecycleFilter,
    sortKey,
    sortDir,
  ]);

  const hasActiveFilters =
    statusFilter !== "" ||
    templateFilter !== "" ||
    standaloneFilter ||
    modelFilter !== "" ||
    lifecycleFilter !== "" ||
    filter !== "";

  const clearFilters = useCallback(() => {
    void setFilter("");
    void setStatusFilterRaw("");
    void setTemplateFilter("");
    void setStandaloneRaw("");
    void setModelFilter("");
    void setLifecycleFilter("");
  }, [
    setFilter,
    setStatusFilterRaw,
    setTemplateFilter,
    setStandaloneRaw,
    setModelFilter,
    setLifecycleFilter,
  ]);

  const openAsset = useCallback(
    (id: string) => {
      transitionNavigate(`/asset/${id}`, { transitionType: NAV_FORWARD });
    },
    [transitionNavigate],
  );

  const tableState =
    assets.length > 0 ? "rows" : connectionState === "live" ? "empty" : "connecting";

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {templates.length > 0 && (
          <Select
            value={standaloneFilter ? STANDALONE_VALUE : templateFilter || ALL_TEMPLATES_VALUE}
            onValueChange={(v) => {
              void setStandaloneRaw(v === STANDALONE_VALUE ? "1" : "");
              void setTemplateFilter(
                !v || v === ALL_TEMPLATES_VALUE || v === STANDALONE_VALUE ? "" : v,
              );
            }}
            items={templateFilterItems}
          >
            <SelectTrigger className="h-8 w-44" aria-label="Template filter">
              <SelectValue placeholder="All templates" />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="start">
              {templateFilterItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Combobox
          value={modelComboValue}
          onValueChange={(v) => void setModelFilter(v?.value ?? "")}
          isItemEqualToValue={(a, b) => a?.value === b?.value}
          onInputValueChange={setModelSearch}
        >
          <ComboboxInput placeholder="All models" className="h-8 w-48" showClear={!!modelFilter} />
          <ComboboxContent>
            <ComboboxList>
              {filteredModelOptions.map(([name, count]) => (
                <ComboboxItem key={name} value={{ value: name, label: formatKebabCase(name) }}>
                  <span className="min-w-0 flex-1 truncate">{formatKebabCase(name)}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">({count})</span>
                </ComboboxItem>
              ))}
              {filteredModelOptions.length === 0 && (
                <p className="py-2 text-center text-xs text-muted-foreground">No models found</p>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>

        {lifecycleOptions.length > 1 && (
          <div className="flex items-center gap-1">
            <Select
              value={lifecycleFilter || "all"}
              onValueChange={(v) => void setLifecycleFilter(!v || v === "all" ? "" : v)}
              items={lifecycleFilterItems}
            >
              <SelectTrigger className="h-8 w-36" aria-label="Lifecycle stage">
                <SelectValue placeholder="All stages" />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                <SelectItem value="all">All stages</SelectItem>
                {lifecycleOptions.map((stage) => (
                  <SelectItem key={stage} value={stage}>
                    {formatSnakeCase(stage)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label="About lifecycle stages"
                    className="flex size-6 items-center justify-center rounded-(--miravo-radius-tight) text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  />
                }
              >
                <HelpCircleIcon className="size-3.5" aria-hidden />
              </TooltipTrigger>
              <TooltipContent side="top">{LIFECYCLE_HINT}</TooltipContent>
            </Tooltip>
          </div>
        )}

        <Select
          value={statusFilter || "all"}
          onValueChange={(v) => void setStatusFilterRaw(!v || v === "all" ? "" : v)}
          items={FLEET_STATUS_FILTER_ITEMS}
        >
          <SelectTrigger className="h-8 w-32" aria-label="Status filter">
            <SelectValue placeholder="All status" />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="start">
            <SelectItem value="all">All status</SelectItem>
            <SelectItem value="healthy">Healthy</SelectItem>
            <SelectItem value="faulted">Faulted</SelectItem>
            <SelectItem value="quarantined">Quarantined</SelectItem>
          </SelectContent>
        </Select>

        <div className="relative">
          <Input
            ref={filterRef}
            placeholder="Search..."
            value={filter}
            onChange={(e) => void setFilter(e.target.value)}
            aria-label="Search assets by id or model"
            className="h-8 w-40 pr-7 text-xs"
          />
          {!filter && (
            <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-(--miravo-radius-tight) border border-border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
              /
            </kbd>
          )}
        </div>

        {hasActiveFilters && (
          <>
            <button
              type="button"
              onClick={clearFilters}
              className="flex items-center gap-1 rounded-(--miravo-radius-tight) px-1 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <XIcon className="size-3" aria-hidden />
              Clear
            </button>
            <span className="text-[10px] text-muted-foreground" aria-live="polite">
              {filtered.length} of {assets.length}
            </span>
          </>
        )}
      </div>

      <FleetTable
        assets={filtered}
        state={tableState}
        templateByAsset={templateByAsset}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={handleSort}
        onOpenAsset={openAsset}
      />
    </div>
  );
}

export { FactoryAssets };
