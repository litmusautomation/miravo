import { BoxesIcon, LayersIcon, LayoutGridIcon, PlugIcon } from "lucide-react";
import { motion } from "motion/react";
import { parseAsString, parseAsStringLiteral, useQueryState } from "nuqs";
import { type ReactNode, useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { FactoryConnectPanel } from "@/components/factory-connect-panel";
import { FactoryIntegrationsSummary } from "@/components/factory-integrations-summary";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useEngineStore } from "@/stores/engine-store";
import { FactoryAssets } from "./factory-assets";
import { FactoryHeader } from "./factory-header";
import { FactoryIntegrations } from "./factory-integrations";
import { FactoryStandalone } from "./factory-standalone";
import { FactoryTemplateCard } from "./factory-template-card";
import { FleetStatus } from "./fleet-status";

const HIGHLIGHT_MS = 2500;
const FACTORY_TABS = ["overview", "assets", "integrations"] as const;

type FactoryTab = (typeof FACTORY_TABS)[number];
type StatusFilter = "" | "healthy" | "faulted" | "quarantined";

function CountChip({ value }: { readonly value: number }) {
  return (
    <span className="rounded-full bg-muted px-1.5 font-mono text-[10px] leading-4 tabular-nums text-muted-foreground">
      {value}
    </span>
  );
}

function TabFade({ children }: { readonly children: ReactNode }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

function NothingRunning() {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border p-5">
      <div className="flex items-center gap-2 text-sm font-medium">
        <LayersIcon className="size-4 text-muted-foreground" aria-hidden />
        Nothing is running yet
      </div>
      <p className="text-xs text-muted-foreground">
        Load a template from the catalog. Its areas, lines and assets show up here, live.
      </p>
      <Link to="/catalog" className={buttonVariants({ size: "sm" })}>
        Open catalog
      </Link>
    </div>
  );
}

function FactoryOverview({ highlight }: { readonly highlight: string }) {
  const { templates, assetCount } = useEngineStore(
    useShallow((s) => ({ templates: s.templates, assetCount: s.assets.length })),
  );
  const empty = templates.length === 0 && assetCount === 0;
  return (
    <div className="@container/overview">
      <div className="grid items-start gap-5 @3xl/overview:grid-cols-[minmax(0,1fr)_20rem] @7xl/overview:grid-cols-[minmax(0,1fr)_22rem]">
        {empty ? (
          <NothingRunning />
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-4">
            {templates.map((t) => (
              <FactoryTemplateCard
                key={t.templateId}
                template={t}
                highlighted={t.templateId === highlight}
              />
            ))}
            <FactoryStandalone />
          </div>
        )}
        <div className="grid min-w-0 gap-5 @xl/overview:grid-cols-2 @3xl/overview:sticky @3xl/overview:top-4 @3xl/overview:grid-cols-1">
          <FactoryConnectPanel />
          <FactoryIntegrationsSummary />
        </div>
      </div>
    </div>
  );
}

function FactoryPage() {
  const { hash } = useLocation();
  const { templates, assetCount } = useEngineStore(
    useShallow((s) => ({ templates: s.templates, assetCount: s.assets.length })),
  );
  const [tab, setTab] = useQueryState(
    "tab",
    parseAsStringLiteral(FACTORY_TABS).withDefault("overview"),
  );
  const [highlight, setHighlight] = useQueryState("highlight", parseAsString.withDefault(""));
  const [statusRaw, setStatus] = useQueryState("status", parseAsString.withDefault(""));
  const statusFilter: StatusFilter =
    statusRaw === "healthy" || statusRaw === "faulted" || statusRaw === "quarantined"
      ? statusRaw
      : "";

  useEffect(() => {
    if (!hash) return;
    if (hash === "#connect") void setTab(null);
    const timer = setTimeout(() => {
      const el = document.getElementById(hash.slice(1));
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      el?.focus({ preventScroll: true });
    }, 50);
    return () => clearTimeout(timer);
  }, [hash, setTab]);

  const hasHighlighted = templates.some((t) => t.templateId === highlight);
  useEffect(() => {
    if (!highlight || !hasHighlighted) return;
    document
      .getElementById(`template-${highlight}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = setTimeout(() => void setHighlight(null, { history: "replace" }), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight, hasHighlighted, setHighlight]);

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      <FactoryHeader />
      <FleetStatus
        statusFilter={statusFilter}
        onStatusFilter={(status) => {
          void setStatus(status || null);
          if (status !== "") void setTab("assets");
        }}
      />

      <Tabs value={tab} onValueChange={(value) => void setTab(value as FactoryTab)}>
        <div className="overflow-x-auto">
          <TabsList variant="line" className="h-10! min-w-max gap-0.5">
            <TabsTrigger value="overview" className="gap-1.5 px-2 text-sm sm:px-3">
              <LayoutGridIcon className="size-3.5 shrink-0 max-sm:hidden" aria-hidden />
              Overview
              <CountChip value={templates.length} />
            </TabsTrigger>
            <TabsTrigger value="assets" className="gap-1.5 px-2 text-sm sm:px-3">
              <BoxesIcon className="size-3.5 shrink-0 max-sm:hidden" aria-hidden />
              Assets
              <CountChip value={assetCount} />
            </TabsTrigger>
            <TabsTrigger value="integrations" className="gap-1.5 px-2 text-sm sm:px-3">
              <PlugIcon className="size-3.5 shrink-0 max-sm:hidden" aria-hidden />
              Integrations
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview" className="py-2">
          <TabFade>
            <FactoryOverview highlight={highlight} />
          </TabFade>
        </TabsContent>
        <TabsContent value="assets" className="py-2">
          <TabFade>
            <FactoryAssets />
          </TabFade>
        </TabsContent>
        <TabsContent value="integrations" className="py-2">
          <TabFade>
            <FactoryIntegrations />
          </TabFade>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export { FactoryPage };
