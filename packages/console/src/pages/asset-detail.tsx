import type { AssetDetail } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { GaugeIcon, SlidersHorizontalIcon } from "lucide-react";
import { motion } from "motion/react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import {
  addTransitionType,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  ViewTransition,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ConsoleFaultShell } from "@/components/auth-screen-backdrop";
import { PageErrorPanel } from "@/components/page-error-panel";
import { QueryFetchError } from "@/components/query-fetch-error";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAssetOperations } from "@/hooks/use-asset-operations";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { ASSET_HMI_CARD_SHELL } from "@/lib/blueprint-card-classes";
import { getErrorMessage } from "@/lib/get-error-message";
import { queryKeys } from "@/lib/query-keys";
import { NAV_BACK } from "@/lib/transition-types";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";
import { ActionsBody, FaultsBody, RemoveAssetBody } from "./asset-detail-actions";
import { AssetCountersHmiPanel, AssetNameplateHmiPanel } from "./asset-detail-asset-panels";
import { AssetHmiHeader } from "./asset-detail-hmi";
import {
  getProcessVariables,
  ProcessFaceplate,
  SETPOINT_SUFFIXES,
  TagsPanel,
} from "./asset-detail-members";
import { StationProduction } from "./asset-detail-production";

const HISTORY_SIZE = 120;

const ASSET_HMI_SECTION_GUTTERS = "gap-4 sm:gap-5 lg:gap-x-6 lg:gap-y-5 xl:gap-x-8";

const ASSET_DETAIL_PAGE_ROOT_CLASS =
  "asset-detail-page relative isolate mx-auto flex min-h-full w-full max-w-screen-2xl flex-col gap-6 p-4 sm:gap-8 sm:p-6";

function isNotFoundError(error: unknown): boolean {
  if (error instanceof Error && "code" in error && (error as { code: string }).code === "NOT_FOUND")
    return true;
  return error instanceof Error && /^404\b/.test(error.message.trim());
}

function AssetDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const handleBack = useCallback(() => {
    startTransition(() => {
      addTransitionType(NAV_BACK);
      navigate("/?tab=assets");
    });
  }, [navigate]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [activeTab, setActiveTab] = useQueryState(
    "tab",
    parseAsStringLiteral(["hmi", "operate", "data", "operations"] as const).withDefault("hmi"),
  );
  const selectedTab = activeTab === "data" || activeTab === "operations" ? "operate" : activeTab;
  useEffect(() => {
    if (activeTab === "data" || activeTab === "operations") void setActiveTab("operate");
  }, [activeTab, setActiveTab]);

  const jumpToOperations = useCallback(
    (anchor: "faults" | "commands") => {
      void setActiveTab("operate");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      });
    },
    [setActiveTab],
  );

  useEffect(() => {
    let gTimer: ReturnType<typeof setTimeout> | null = null;
    let gActive = false;
    const clearChord = () => {
      gActive = false;
      if (gTimer) {
        clearTimeout(gTimer);
        gTimer = null;
      }
    };
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable)
          return;
      }
      if (gActive) {
        if (e.key === "f") {
          jumpToOperations("faults");
          e.preventDefault();
        } else if (e.key === "c") {
          jumpToOperations("commands");
          e.preventDefault();
        }
        clearChord();
        return;
      }
      if (e.key === "g") {
        gActive = true;
        gTimer = setTimeout(clearChord, 1200);
        return;
      }
      if (e.key === "b" && !e.shiftKey) {
        handleBack();
        e.preventDefault();
      } else if (e.key === "?") {
        setShowShortcuts(true);
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.removeEventListener("keydown", handler);
      clearChord();
    };
  }, [handleBack, jumpToOperations]);
  const detailQuery = useQuery({
    queryKey: queryKeys.assets.detail(id ?? ""),
    queryFn: () => fetchJSON<AssetDetail>(`/assets/${id}`, AdminRoutes.assetDetail),
    enabled: id !== undefined,
  });
  // Deferring the query data makes the scaffold → full-detail flip land inside
  // a React Transition, which lets the ViewTransition wrapping the Tabs block
  // fire its `enter` animation when tabs mount. Without this the data flip
  // would be a plain state update and the VT would not animate.
  const rawDetail = detailQuery.data ?? null;
  const detail = useDeferredValue(rawDetail);
  const loadError = detailQuery.isError;
  const memberValues = useEngineStore((s) => (id ? s.memberValues.get(id) : undefined));
  const models = useEngineStore((s) => s.models);
  const assets = useEngineStore((s) => s.assets);
  const assetSummary = useMemo(() => assets.find((inst) => inst.id === id), [assets, id]);
  const liveActiveFaults = assetSummary?.activeFaults;

  const historyRef = useRef<Map<string, Array<{ value: number; tick: number }>>>(new Map());
  const tick = useEngineStore((s) => s.tick);
  useEffect(() => {
    if (!memberValues || !id) return;
    const history = historyRef.current;
    for (const [name, mv] of memberValues) {
      if (typeof mv.value !== "number") continue;
      const prev = history.get(name) ?? [];
      if (prev[prev.length - 1]?.tick === tick) continue;
      // New array ref each tick — Recharts memoizes data by reference, so
      // mutating in place silently skips redraws. Tail-trimmed to HISTORY_SIZE.
      const trimmed =
        prev.length >= HISTORY_SIZE ? prev.slice(prev.length - HISTORY_SIZE + 1) : prev;
      history.set(name, [...trimmed, { value: mv.value, tick }]);
    }
  }, [memberValues, tick, id]);

  const processVariables = useMemo(() => {
    if (!detail) return [];
    return getProcessVariables(detail);
  }, [detail]);

  const stateMembers = useMemo(() => {
    if (!detail) return { operational: [], counters: [], reference: [] };
    const pvNames = new Set(processVariables.map(([n]) => n));
    const all = Object.entries(detail.members).filter(([n]) => !pvNames.has(n));

    const operational: typeof all = [];
    const counters: typeof all = [];
    const reference: typeof all = [];

    for (const entry of all) {
      const [, m] = entry;
      const dt = m.meta.dataType;
      const kind = m.meta.kind;
      const unit = m.meta.unit;

      const isBinarySignal =
        unit === "pu" && m.meta.euRange?.[0] === 0 && m.meta.euRange?.[1] === 1;

      if (kind === "property") {
        reference.push(entry);
      } else if (dt === "Boolean" || dt === "String" || isBinarySignal) {
        operational.push(entry);
      } else if (unit === "count" || dt === "UInt16" || dt === "UInt32") {
        counters.push(entry);
      } else if (
        m.meta.access === "readwrite" ||
        SETPOINT_SUFFIXES.some((s) => entry[0].endsWith(s))
      ) {
        operational.push(entry);
      } else if (unit === "pu" || unit === "h") {
        counters.push(entry);
      } else {
        reference.push(entry);
      }
    }
    return { operational, counters, reference };
  }, [detail, processVariables]);

  const availableFaults = useMemo(() => {
    if (!detail) return [];
    const modelDef = models.find((m) => m.name === detail.assetType);
    return modelDef?.faultNames ?? [];
  }, [detail, models]);

  const activeFaults = liveActiveFaults ?? detail?.activeFaults ?? [];

  const showQuality = useMemo(() => {
    if (!memberValues) return activeFaults.length > 0;
    for (const [, mv] of memberValues) {
      if (mv.quality !== "good") return true;
    }
    return false;
  }, [memberValues, activeFaults.length]);

  const stringEnumMembers = useMemo(
    () => stateMembers.operational.filter(([, m]) => m.meta.dataType === "String"),
    [stateMembers.operational],
  );
  const nonStringOperationalMembers = useMemo(
    () => stateMembers.operational.filter(([, m]) => m.meta.dataType !== "String"),
    [stateMembers.operational],
  );

  const operations = useAssetOperations(id, detail, () => detailQuery.refetch());

  if (!detail) {
    if (loadError) {
      if (isNotFoundError(detailQuery.error)) {
        return (
          <ConsoleFaultShell className="min-h-full">
            <div className="flex min-h-[40vh] items-center justify-center p-6 sm:p-12">
              <div className="w-full max-w-md">
                <PageErrorPanel
                  eyebrow="Asset lookup"
                  stamp="404"
                  title="Asset not found"
                  detail={id ?? "Unknown asset id"}
                  detailLabel="Requested asset"
                  primaryLabel="Back to Assets"
                  onPrimary={handleBack}
                >
                  <p>
                    The requested asset is no longer in the running factory or the URL is wrong.
                  </p>
                  <p>Return to Assets and pick a live asset from the current factory.</p>
                </PageErrorPanel>
              </div>
            </div>
          </ConsoleFaultShell>
        );
      }

      return (
        <ConsoleFaultShell className="min-h-full">
          <div className="flex min-h-[40vh] flex-col items-center justify-center gap-4 p-6 sm:p-12">
            <div className="w-full max-w-md">
              <QueryFetchError
                message={getErrorMessage(detailQuery.error, "Could not load asset.")}
                onRetry={() => void detailQuery.refetch()}
                isRetrying={detailQuery.isFetching}
              />
            </div>
            <Button variant="outline" size="sm" onClick={handleBack}>
              Back to Assets
            </Button>
          </div>
        </ConsoleFaultShell>
      );
    }
    if (assetSummary) {
      const scaffoldDetail: AssetDetail = {
        id: assetSummary.id,
        assetType: assetSummary.model,
        browsePath: assetSummary.browsePath,
        lifecycleStage: assetSummary.lifecycleStage,
        operatingHours: assetSummary.operatingHours,
        activeFaults: assetSummary.activeFaults,
        isQuarantined: assetSummary.isQuarantined,
        parameters: {},
        controls: { members: [], methods: [], faults: [] },
        inputs: {},
        members: {},
        methods: {},
      };
      return (
        <div className={ASSET_DETAIL_PAGE_ROOT_CLASS}>
          <AssetHmiHeader
            detail={scaffoldDetail}
            tick={tick}
            activeFaults={activeFaults}
            memberValues={memberValues}
            onBack={handleBack}
          />
        </div>
      );
    }
    return null;
  }

  const hasSignals = stateMembers.operational.length > 0;
  const hasCounters = stateMembers.counters.length > 0;
  const hasNameplate =
    stateMembers.reference.length > 0 || Object.keys(detail.parameters).length > 0;
  const hasData = hasSignals || hasCounters || hasNameplate;
  const hasCommands = Object.keys(detail.methods).length > 0;
  const onlySignalsPanel = hasSignals && !hasCounters && !hasNameplate;
  const stackedRightColumn = hasSignals && hasCounters && hasNameplate;

  return (
    <div className={ASSET_DETAIL_PAGE_ROOT_CLASS}>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 hidden select-none overflow-hidden md:block"
      >
        <span
          className="absolute -top-2 left-0 whitespace-nowrap uppercase leading-none opacity-35 blur-[2px]"
          style={{
            fontFamily: "var(--miravo-font-heading)",
            fontSize: "clamp(5rem, 14vw, 12rem)",
            fontWeight: "var(--miravo-weight-medium)",
            letterSpacing: "var(--miravo-tracking-heading)",
            color: "var(--miravo-ghost)",
          }}
        >
          {detail.assetType.replace(/_/g, " ")}
        </span>
      </div>

      <AssetHmiHeader
        detail={detail}
        tick={tick}
        activeFaults={activeFaults}
        memberValues={memberValues}
        onBack={handleBack}
      />

      <StationProduction detail={detail} memberValues={memberValues} />

      <ViewTransition enter="fade-in" default="none">
        <Tabs
          value={selectedTab}
          onValueChange={(value) => {
            void setActiveTab(value as "hmi" | "operate");
          }}
          className="min-h-0 flex-1"
        >
          <div className="shrink-0 overflow-x-auto">
            <TabsList variant="line" className="h-10! min-w-max gap-0.5">
              <TabsTrigger value="hmi" className="gap-1.5 px-3 text-sm">
                <GaugeIcon className="size-3.5 shrink-0" />
                HMI
              </TabsTrigger>
              <TabsTrigger value="operate" className="gap-1.5 px-3 text-sm">
                <SlidersHorizontalIcon className="size-3.5 shrink-0" />
                Operate
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="hmi" className="flex-1 py-2">
            <motion.div
              key="hmi"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
            >
              <ProcessFaceplate
                detail={detail}
                processVariables={processVariables}
                memberValues={memberValues}
                historyRef={historyRef}
                tick={tick}
                showQuality={showQuality}
              />
            </motion.div>
          </TabsContent>

          <TabsContent value="operate" className="flex-1 py-2">
            <motion.div
              key="operate"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              className="flex min-w-0 flex-col gap-4"
            >
              {hasData && (
                <section
                  aria-label="Data"
                  className={cn(
                    "grid min-w-0 grid-cols-1",
                    ASSET_HMI_SECTION_GUTTERS,
                    stackedRightColumn && "lg:grid-cols-2 lg:grid-rows-[auto_auto] lg:items-start",
                    !stackedRightColumn &&
                      hasSignals &&
                      (hasCounters || hasNameplate) &&
                      "lg:grid-cols-2 lg:items-start",
                  )}
                >
                  {hasSignals && (
                    <TagsPanel
                      stringEnumMembers={stringEnumMembers}
                      nonStringOperationalMembers={nonStringOperationalMembers}
                      memberValues={memberValues}
                      className={cn(
                        "min-h-0 min-w-0 self-stretch",
                        onlySignalsPanel && "lg:col-span-2",
                        stackedRightColumn && "lg:row-span-2",
                      )}
                    />
                  )}

                  {!hasSignals && hasCounters && hasNameplate && (
                    <div className="flex min-h-0 min-w-0 flex-col gap-6 lg:col-span-2">
                      <AssetCountersHmiPanel
                        counters={stateMembers.counters}
                        memberValues={memberValues}
                      />
                      <AssetNameplateHmiPanel
                        detail={detail}
                        referenceMembers={stateMembers.reference}
                        memberValues={memberValues}
                      />
                    </div>
                  )}

                  {!hasSignals && hasCounters && !hasNameplate && (
                    <AssetCountersHmiPanel
                      className="lg:col-span-2"
                      counters={stateMembers.counters}
                      memberValues={memberValues}
                    />
                  )}

                  {!hasSignals && !hasCounters && hasNameplate && (
                    <AssetNameplateHmiPanel
                      className="lg:col-span-2"
                      detail={detail}
                      referenceMembers={stateMembers.reference}
                      memberValues={memberValues}
                    />
                  )}

                  {hasSignals && hasCounters && (
                    <AssetCountersHmiPanel
                      className="min-h-0 min-w-0 self-stretch lg:col-start-2 lg:row-start-1"
                      counters={stateMembers.counters}
                      memberValues={memberValues}
                    />
                  )}

                  {hasSignals && hasNameplate && (
                    <AssetNameplateHmiPanel
                      className={cn(
                        "min-h-0 min-w-0 self-stretch lg:col-start-2",
                        stackedRightColumn ? "lg:row-start-2" : "lg:row-start-1",
                      )}
                      detail={detail}
                      referenceMembers={stateMembers.reference}
                      memberValues={memberValues}
                    />
                  )}
                </section>
              )}

              <section
                aria-label="Operations"
                className={cn(
                  ASSET_HMI_CARD_SHELL,
                  "grid grid-cols-1",
                  hasCommands && "lg:grid-cols-2",
                )}
              >
                <FaultsBody
                  activeFaults={activeFaults}
                  availableFaults={availableFaults}
                  onTriggerFault={operations.triggerFault}
                  onClearFault={operations.clearFault}
                />
                {hasCommands && (
                  <div className="border-t border-border/50 lg:border-l lg:border-t-0">
                    <ActionsBody
                      detail={detail}
                      methodArgs={operations.methodArgs}
                      setMethodArgs={operations.setMethodArgs}
                      onInvoke={operations.invoke}
                      isPending={operations.isPending}
                      pendingMethod={operations.pendingMethod}
                    />
                  </div>
                )}
              </section>
              <RemoveAssetBody assetId={detail.id} onRemoved={handleBack} />
            </motion.div>
          </TabsContent>
        </Tabs>
      </ViewTransition>

      <ShortcutsDialog open={showShortcuts} onOpenChange={setShowShortcuts} />
    </div>
  );
}

function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const rows: Array<{ keys: readonly string[]; label: string }> = [
    { keys: ["g", "f"], label: "Jump to Alarms" },
    { keys: ["g", "c"], label: "Jump to Commands" },
    { keys: ["b"], label: "Back to Assets" },
    { keys: ["?"], label: "Show this sheet" },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle className="font-heading text-lg font-semibold tracking-tight">
          Keyboard shortcuts
        </DialogTitle>
        <DialogDescription className="text-sm text-muted-foreground">
          Navigate this asset without leaving the keyboard.
        </DialogDescription>
        <ul className="flex flex-col gap-2 pt-1">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center justify-between gap-4">
              <span className="text-sm text-foreground">{row.label}</span>
              <span className="flex items-center gap-1">
                {row.keys.map((k, i) => (
                  <span key={`${row.label}-${k}`} className="flex items-center gap-1">
                    <kbd className="rounded-[var(--miravo-radius-tight)] border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                      {k}
                    </kbd>
                    {i < row.keys.length - 1 && (
                      <span className="text-[10px] text-muted-foreground">then</span>
                    )}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export { AssetDetailPage };
