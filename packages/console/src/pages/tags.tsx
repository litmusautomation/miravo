import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  type ExpandedState,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import {
  BracesIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DatabaseIcon,
  DownloadIcon,
  Table2Icon,
} from "lucide-react";
import { parseAsInteger, parseAsString, useQueryState } from "nuqs";
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { ExportIntegrationDialog } from "@/components/export-integration-dialog";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import {
  EXPORT_DROPDOWN_SURFACE_CLASS,
  EXPORT_MENU_ITEM_ROW_CLASS,
  EXPORT_OUTLINE_CONTROL_CLASS,
  EXPORT_SECTION_LABEL_CLASS,
} from "@/lib/export-control-ui";
import { matchesAssetFilter, matchesKebabFilter } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import type { ManifestTag } from "@/lib/le-export";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";
import { TagsFilterBar } from "./tags-filters";
import { COLUMNS, downloadCsv, ExpandedRowDetail } from "./tags-table";

interface ManifestResponse {
  readonly template?: string;
  readonly generatedAt: string;
  readonly protocols: Record<string, { enabled: boolean; port?: number }>;
  readonly tags: readonly ManifestTag[];
  readonly summary: {
    readonly totalTags: number;
    readonly totalAssets: number;
    readonly enabledProtocols: readonly string[];
  };
}

const PAGE_SIZE_OPTIONS = [10, 15, 25, 50, 100] as const;
const DEFAULT_PAGE_SIZE = 15;
const FILTER_OPTION_LIMIT = 100;

function normalizePageSize(value: number): (typeof PAGE_SIZE_OPTIONS)[number] {
  return PAGE_SIZE_OPTIONS.includes(value as (typeof PAGE_SIZE_OPTIONS)[number])
    ? (value as (typeof PAGE_SIZE_OPTIONS)[number])
    : DEFAULT_PAGE_SIZE;
}

function escapeCsvValue(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function TagsPage() {
  const [leDialogOpen, setLeDialogOpen] = useState(false);
  const memberSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      memberSearchRef.current?.focus();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const [protocol, setProtocol] = useQueryState("protocol", parseAsString.withDefault(""));
  const [asset, setAsset] = useQueryState("asset", parseAsString.withDefault(""));
  const [model, setModel] = useQueryState("model", parseAsString.withDefault(""));
  const [member, setMember] = useQueryState("member", parseAsString.withDefault(""));
  const [perPageParam, setPerPage] = useQueryState(
    "perPage",
    parseAsInteger.withDefault(DEFAULT_PAGE_SIZE),
  );
  const perPage = normalizePageSize(perPageParam);

  const assetCount = useEngineStore((s) => s.assetCount);
  const manifestQuery = useQuery({
    queryKey: queryKeys.tags.manifest(assetCount),
    queryFn: () => fetchJSON<ManifestResponse>("/manifest", AdminRoutes.manifest),
    placeholderData: keepPreviousData,
  });
  const manifest = manifestQuery.data ?? null;
  const manifestError = manifestQuery.isError;
  const isInitialManifestLoading = manifestQuery.isPending && !manifest && !manifestError;
  const manifestErrorMessage = getErrorMessage(manifestQuery.error, "Failed to fetch manifest.");

  const tags = manifest?.tags ?? [];
  const enabledProtocols = manifest?.summary?.enabledProtocols ?? [];
  const deferredMember = useDeferredValue(member);

  const variableTags = useMemo(() => tags.filter((s) => s.kind === "variable"), [tags]);

  const assetOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of variableTags) counts.set(s.asset, (counts.get(s.asset) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [variableTags]);

  const modelOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of variableTags) counts.set(s.model, (counts.get(s.model) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [variableTags]);

  const filtered = useMemo(() => {
    const normalizedMember = deferredMember.trim().toLowerCase();
    if (!protocol && !asset && !model && !normalizedMember) return variableTags;

    const result: ManifestTag[] = [];
    for (const tag of variableTags) {
      if (protocol && tag.protocols[protocol] == null) continue;
      if (asset && tag.asset !== asset) continue;
      if (model && tag.model !== model) continue;
      if (normalizedMember && !tag.member.toLowerCase().includes(normalizedMember)) continue;
      result.push(tag);
    }
    return result;
  }, [variableTags, protocol, asset, model, deferredMember]);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [pageIndex, setPageIndex] = useState(0);

  const hasFilters = protocol !== "" || asset !== "" || model !== "" || member !== "";

  const clearFilters = useCallback(() => {
    void setProtocol("");
    void setAsset("");
    void setModel("");
    void setMember("");
    setPageIndex(0);
  }, [setProtocol, setAsset, setModel, setMember]);

  const table = useReactTable({
    data: filtered,
    columns: COLUMNS,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => true,
    getPaginationRowModel: getPaginationRowModel(),
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    onPaginationChange: (updater) => {
      const next =
        typeof updater === "function" ? updater({ pageIndex, pageSize: perPage }) : updater;
      setPageIndex(next.pageIndex);
      void setPerPage(next.pageSize);
    },
    state: { sorting, expanded, pagination: { pageIndex, pageSize: perPage } },
  });
  const computedPageCount = Math.ceil(filtered.length / perPage);

  useEffect(() => {
    if (perPageParam !== perPage) void setPerPage(perPage);
  }, [perPage, perPageParam, setPerPage]);

  useEffect(() => {
    if (computedPageCount > 0 && pageIndex >= computedPageCount)
      setPageIndex(computedPageCount - 1);
  }, [computedPageCount, pageIndex]);

  const handlePageSizeChange = useCallback(
    (size: number) => {
      setPageIndex(0);
      void setPerPage(size);
    },
    [setPerPage],
  );

  const handleProtocolFilterChange = useCallback(
    (value: string) => {
      setPageIndex(0);
      void setProtocol(value);
    },
    [setProtocol],
  );

  const handleAssetFilterChange = useCallback(
    (value: string) => {
      setPageIndex(0);
      void setAsset(value);
    },
    [setAsset],
  );

  const handleModelFilterChange = useCallback(
    (value: string) => {
      setPageIndex(0);
      void setModel(value);
    },
    [setModel],
  );

  const handleMemberFilterChange = useCallback(
    (value: string) => {
      setPageIndex(0);
      void setMember(value);
    },
    [setMember],
  );

  const [assetSearch, setAssetSearch] = useState("");
  const [modelSearch, setModelSearch] = useState("");
  const deferredAssetSearch = useDeferredValue(assetSearch);
  const deferredModelSearch = useDeferredValue(modelSearch);

  const filteredAssetOptions = useMemo(
    () =>
      (deferredAssetSearch
        ? assetOptions.filter(([name]) => matchesAssetFilter(name, deferredAssetSearch))
        : assetOptions
      ).slice(0, FILTER_OPTION_LIMIT),
    [assetOptions, deferredAssetSearch],
  );

  const filteredModelOptions = useMemo(
    () =>
      (deferredModelSearch
        ? modelOptions.filter(([name]) => matchesKebabFilter(name, deferredModelSearch))
        : modelOptions
      ).slice(0, FILTER_OPTION_LIMIT),
    [modelOptions, deferredModelSearch],
  );

  const visibleRows = table.getRowModel().rows;
  const pageRowCount = visibleRows.length;
  const rangeStart = pageRowCount === 0 || filtered.length === 0 ? 0 : pageIndex * perPage + 1;
  const rangeEnd =
    pageRowCount === 0 || filtered.length === 0 ? 0 : pageIndex * perPage + pageRowCount;
  const pageCount = computedPageCount;
  const displayPage = filtered.length === 0 || pageCount === 0 ? 0 : pageIndex + 1;

  const handleCsvExport = useCallback(() => {
    const protocolsForCsv = protocol ? [protocol] : enabledProtocols;
    const headerRow = [
      "asset",
      "member",
      "model",
      "dataType",
      "unit",
      "access",
      "browsePath",
      ...(protocolsForCsv.includes("mqtt") ? ["mqtt_topic"] : []),
      ...(protocolsForCsv.includes("sparkplug") ? ["sparkplug_topic", "sparkplug_metric"] : []),
      ...(protocolsForCsv.includes("opcua") ? ["opcua_nodeId"] : []),
      ...(protocolsForCsv.includes("s7")
        ? ["s7_address", "s7_db", "s7_byte_offset", "s7_byte_length"]
        : []),
      ...(protocolsForCsv.includes("modbus")
        ? ["modbus_address", "modbus_count", "modbus_encoding"]
        : []),
    ];
    const rows = filtered.map((s) => {
      const sparkplug = s.protocols["sparkplug"] as Record<string, unknown> | undefined;
      const s7 = s.protocols["s7"];
      const mqtt = s.protocols["mqtt"] as Record<string, unknown> | undefined;
      const opcua = s.protocols["opcua"] as Record<string, unknown> | undefined;
      const modbus = s.protocols["modbus"] as Record<string, unknown> | undefined;
      return [
        s.asset,
        s.member,
        s.model,
        s.dataType,
        s.unit ?? "",
        s.access,
        s.browsePath,
        ...(protocolsForCsv.includes("mqtt") ? [String(mqtt?.["topic"] ?? "")] : []),
        ...(protocolsForCsv.includes("sparkplug")
          ? [String(sparkplug?.["topic"] ?? ""), String(sparkplug?.["metric"] ?? "")]
          : []),
        ...(protocolsForCsv.includes("opcua") ? [String(opcua?.["nodeId"] ?? "")] : []),
        ...(protocolsForCsv.includes("s7")
          ? [
              String(s7?.["address"] ?? ""),
              String(s7?.["dbNumber"] ?? ""),
              String(s7?.["byteOffset"] ?? ""),
              String(s7?.["byteLength"] ?? ""),
            ]
          : []),
        ...(protocolsForCsv.includes("modbus")
          ? [
              String(modbus?.["address"] ?? ""),
              String(modbus?.["count"] ?? ""),
              String(modbus?.["registerType"] ?? ""),
            ]
          : []),
      ];
    });
    const csv = [
      headerRow.map(escapeCsvValue).join(","),
      ...rows.map((r) => r.map(escapeCsvValue).join(",")),
    ].join("\n");
    downloadCsv(csv, "miravo-tags.csv");
  }, [filtered, protocol, enabledProtocols]);

  if (manifestError && !manifest) {
    return (
      <ConsoleFaultShell className="min-h-full">
        <div className="flex min-h-[40vh] flex-col items-center justify-center p-6 sm:p-12">
          <div className="w-full max-w-md">
            <QueryFetchError
              message={manifestErrorMessage}
              onRetry={() => void manifestQuery.refetch()}
              isRetrying={manifestQuery.isFetching}
            />
          </div>
        </div>
      </ConsoleFaultShell>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      {manifestError && manifest ? (
        <QueryFetchError
          message={`${manifestErrorMessage} Showing cached tags.`}
          onRetry={() => void manifestQuery.refetch()}
          isRetrying={manifestQuery.isFetching}
        />
      ) : null}
      <div className="flex items-center justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Tag Explorer</h1>
          <p className="text-sm text-muted-foreground">
            {isInitialManifestLoading
              ? "Loading tag manifest..."
              : `${manifest?.summary?.totalAssets ?? 0} assets · ${enabledProtocols.length} protocols`}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className={cn(EXPORT_OUTLINE_CONTROL_CLASS, "px-3")}
              />
            }
          >
            <DownloadIcon className="size-3.5 opacity-90" aria-hidden />
            Export
            <ChevronDownIcon className="size-3 opacity-60" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={6}
            className={cn("min-w-[13.5rem]", EXPORT_DROPDOWN_SURFACE_CLASS)}
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className={EXPORT_SECTION_LABEL_CLASS}>Export</DropdownMenuLabel>
              <DropdownMenuSeparator className="bg-border/60" />
              <DropdownMenuItem onClick={handleCsvExport} className={EXPORT_MENU_ITEM_ROW_CLASS}>
                <Table2Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
                Download CSV
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setLeDialogOpen(true)}
                className={EXPORT_MENU_ITEM_ROW_CLASS}
              >
                <BracesIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
                Export for Integration…
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <TagsFilterBar
        protocol={protocol}
        asset={asset}
        model={model}
        member={member}
        enabledProtocols={enabledProtocols}
        hasFilters={hasFilters}
        memberSearchRef={memberSearchRef}
        onProtocolChange={handleProtocolFilterChange}
        onAssetChange={handleAssetFilterChange}
        onModelChange={handleModelFilterChange}
        onMemberChange={handleMemberFilterChange}
        onClearFilters={clearFilters}
        onAssetSearch={setAssetSearch}
        onModelSearch={setModelSearch}
        filteredAssetOptions={filteredAssetOptions}
        filteredModelOptions={filteredModelOptions}
      />

      {filtered.length !== variableTags.length && variableTags.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Showing{" "}
          <span className="font-medium tabular-nums text-foreground">{filtered.length}</span> of{" "}
          <span className="tabular-nums">{variableTags.length}</span> tags
        </p>
      )}

      <Card className="min-w-0 py-0">
        <CardContent className="p-0">
          <div className="min-w-0 overflow-auto">
            <table className="w-full caption-bottom text-sm">
              <thead className="sticky top-0 z-10 border-b bg-background [&_tr]:border-b">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr
                    key={headerGroup.id}
                    className="border-b transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  >
                    {headerGroup.headers.map((header) => {
                      const meta = header.column.columnDef.meta as
                        | { hideClass?: string; cellClass?: string }
                        | undefined;
                      return (
                        <th
                          key={header.id}
                          className={`h-10 whitespace-nowrap px-1.5 text-left text-xs font-medium text-muted-foreground sm:px-4 ${meta?.hideClass ?? ""} ${meta?.cellClass ?? ""}`}
                        >
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </th>
                      );
                    })}
                  </tr>
                ))}
              </thead>
              <tbody className="[&_tr:last-child]:border-0">
                {isInitialManifestLoading ? null : visibleRows.length > 0 ? (
                  visibleRows.map((row) => {
                    const isExpanded = row.getIsExpanded();
                    const visibleCells = row.getVisibleCells();
                    return (
                      <React.Fragment key={row.id}>
                        <tr
                          tabIndex={0}
                          className="cursor-pointer border-b transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:bg-sidebar-accent focus-visible:outline-none"
                          onClick={() => row.toggleExpanded()}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            row.toggleExpanded();
                          }}
                        >
                          {visibleCells.map((cell) => {
                            const meta = cell.column.columnDef.meta as
                              | { hideClass?: string; cellClass?: string }
                              | undefined;
                            return (
                              <td
                                key={cell.id}
                                className={`whitespace-nowrap px-1.5 py-1.5 text-left sm:px-4 ${meta?.hideClass ?? ""} ${meta?.cellClass ?? ""}`}
                              >
                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                              </td>
                            );
                          })}
                        </tr>
                        {isExpanded && (
                          <tr>
                            <td colSpan={visibleCells.length} className="p-0">
                              <div className="border-b">
                                <div className="px-1.5 py-3 pl-6 sm:px-4 sm:pl-10">
                                  <ExpandedRowDetail
                                    tag={row.original}
                                    enabledProtocols={enabledProtocols}
                                  />
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={COLUMNS.length} className="h-32 px-2 text-center sm:px-4">
                      {variableTags.length === 0 ? (
                        <div className="flex flex-col items-center gap-2">
                          <DatabaseIcon className="size-8 text-muted-foreground" />
                          <p className="text-sm text-muted-foreground">No tags available</p>
                          <Link
                            to="/catalog"
                            className="text-xs text-primary underline-offset-4 hover:underline"
                          >
                            Start a factory from the Catalog to generate tags
                          </Link>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No matching tags.{" "}
                          <span className="text-xs">Try adjusting your filters.</span>
                        </p>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <div className="px-3 py-2 text-xs text-muted-foreground">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="flex items-center justify-between gap-3 sm:justify-start sm:gap-5">
            <p className="min-w-0 leading-tight">
              <span className="font-medium tabular-nums text-foreground">
                {rangeStart === 0 ? "0" : `${rangeStart}\u2013${rangeEnd}`}
              </span>{" "}
              <span className="text-muted-foreground">of {filtered.length} tags</span>
            </p>
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <Select
                value={String(perPage)}
                onValueChange={(v) => v && handlePageSizeChange(Number(v))}
              >
                <SelectTrigger className="h-8 w-[4.25rem]" aria-label="Rows per page">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZE_OPTIONS.map((size) => (
                    <SelectItem key={size} value={String(size)}>
                      {size}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="hidden text-muted-foreground sm:inline">per page</span>
            </div>
          </div>
          <nav
            className="flex items-center justify-center gap-2 border-border/60 border-t pt-2 sm:justify-end sm:border-0 sm:pt-0"
            aria-label="Table pages"
          >
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-8 shrink-0 p-0"
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
              aria-label="Previous page"
            >
              <ChevronLeftIcon className="size-3.5" />
            </Button>
            <span className="min-w-[5ch] text-center text-sm font-medium tabular-nums whitespace-nowrap text-foreground">
              {displayPage} / {pageCount}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-8 shrink-0 p-0"
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
              aria-label="Next page"
            >
              <ChevronRightIcon className="size-3.5" />
            </Button>
          </nav>
        </div>
      </div>

      <ExportIntegrationDialog
        open={leDialogOpen}
        onOpenChange={setLeDialogOpen}
        tags={filtered}
        totalTags={tags.length}
        enabledProtocols={enabledProtocols}
        selectedAsset={asset || undefined}
      />
    </div>
  );
}

export { TagsPage };
