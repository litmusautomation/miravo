import type { LoadedTemplate } from "@miravo/shared";
import { ADMIN_USERNAME } from "@miravo/shared/admin";
import { ArrowLeftIcon, FactoryIcon } from "lucide-react";
import { useQueryState } from "nuqs";
import { use, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { buttonVariants } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import { factoryAssetsHref } from "@/lib/factory-assets-href";
import { cn } from "@/lib/utils";
import { type RuntimeConnectionState, useEngineStore } from "@/stores/engine-store";
import { FloorCanvas } from "./floor-canvas";
import type { AnyFloorEntry } from "./layouts/layout";
import { hasFloor, loadFloor } from "./layouts/registry";
import type { AssetStatus, FloorRuntime } from "./runtime";
import { ActivityPanel } from "./ui/activity-panel";
import { AssetPanel } from "./ui/asset-panel";
import { FloorSplit, InspectorToggle, useInspectorPanel } from "./ui/floor-split";
import { LinePanel } from "./ui/line-panel";
import { RunControls } from "./ui/run-controls";
import { useFloorFeed } from "./use-floor-feed";

const ENGINE_DOT: Readonly<Record<string, string>> = {
  running: "bg-success",
  paused: "bg-warning",
  stopped: "bg-destructive",
};

const STATUS_MS = 500;

function headerStatus(
  linkState: RuntimeConnectionState,
  engineState: string,
): { readonly label: string; readonly dot: string } {
  if (linkState === "live")
    return { label: engineState, dot: ENGINE_DOT[engineState] ?? "bg-muted-foreground/50" };
  const label = linkState === "booting" ? "connecting" : linkState;
  return { label: label === "unauthenticated" ? "signed out" : label, dot: "bg-warning" };
}

function Notice({
  title,
  body,
  to = "/",
  action = "Back to Factory",
}: {
  readonly title: string;
  readonly body: string;
  readonly to?: string;
  readonly action?: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <FactoryIcon className="size-6 text-muted-foreground" aria-hidden />
      <h1 className="font-heading text-lg font-medium tracking-tight">{title}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
      <Link to={to} className={buttonVariants({ size: "sm", variant: "outline" })}>
        {action}
      </Link>
    </div>
  );
}

function FloorPage() {
  const { templateId = "" } = useParams<{ templateId: string }>();
  const template = useEngineStore((s) => s.templates.find((t) => t.templateId === templateId));
  const floor = useEngineStore((s) => template && hasFloor(templateId, template.assetIds, s));
  if (!template) {
    return (
      <Notice
        title="Template not running"
        body="Load it from the Catalog, then open its floor from the Factory page."
      />
    );
  }
  if (!floor) {
    return (
      <Notice
        title="No floor for this template"
        body="This template has no matching floor layout. Browse its assets instead."
        to={factoryAssetsHref({ template: templateId })}
        action="Open assets"
      />
    );
  }
  return <TemplateFloor key={templateId} template={template} entry={use(loadFloor(templateId))} />;
}

function TemplateFloor({
  template,
  entry,
}: {
  readonly template: LoadedTemplate;
  readonly entry: AnyFloorEntry;
}) {
  const { feed, line, speed } = useFloorFeed(template);
  const assets = useEngineStore((s) => s.assets);
  const engineState = useEngineStore((s) => s.engineState);
  const linkState = useEngineStore((s) => s.connectionState);
  const status = headerStatus(linkState, engineState);
  const resolution = entry.resolve({ template, assets, line });
  const idsKey = resolution.status === "ready" ? JSON.stringify(resolution.ids) : "";
  const stableIds = useMemo(() => (idsKey ? (JSON.parse(idsKey) as object) : null), [idsKey]);
  const things = useMemo(() => (stableIds ? entry.things(stableIds) : []), [entry, stableIds]);
  const [selected, setSelected] = useQueryState("asset");
  const { username, isLoading } = useAuth();
  const Presenter = !isLoading && username === ADMIN_USERNAME ? entry.Presenter : undefined;
  const { hash } = useLocation();
  const presenterTab = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState("inspect");
  const [runtime, setRuntime] = useState<FloorRuntime | null>(null);
  const statusOf = (key: string): AssetStatus => runtime?.status(key) ?? ["--", ""];
  const thing = things.find((t) => t.key === selected) ?? null;

  const [, setPulse] = useState(0);
  const showsOverview = thing === null;
  useEffect(() => {
    if (!showsOverview) return;
    const timer = setInterval(() => setPulse((n) => n + 1), STATUS_MS);
    return () => clearInterval(timer);
  }, [showsOverview]);

  const arrival = useRef(selected);
  const inspectTab = useRef<HTMLButtonElement>(null);
  const select = (key: string | null) => {
    arrival.current = null;
    void setSelected(key);
    setTab("inspect");
  };
  const asideRef = useRef<HTMLElement>(null);
  const inspector = useInspectorPanel();
  useEffect(() => {
    if (!Presenter || hash !== "#presenter" || arrival.current) return;
    inspector.expand();
    setTab("presenter");
    presenterTab.current?.focus({ preventScroll: true });
  }, [Presenter, hash, inspector.expand]);
  useEffect(() => {
    if (tab !== "presenter" || !matchMedia("(max-width: 63.999rem)").matches) return;
    asideRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [tab]);
  useEffect(() => {
    if (!thing || thing.key !== arrival.current) return;
    inspector.expand();
    const frame = requestAnimationFrame(() => {
      arrival.current = null;
      if (!matchMedia("(max-width: 63.999rem)").matches) return;
      inspectTab.current?.focus({ preventScroll: true });
      asideRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [thing, inspector.expand]);
  const selectOnFloor = (key: string | null) => {
    select(key);
    if (!key) return;
    inspector.expand();
    if (matchMedia("(max-width: 63.999rem)").matches)
      asideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const nameOf = (assetId: string) => things.find((t) => t.assetId === assetId)?.name ?? assetId;

  return (
    <div className="flex min-h-full flex-col lg:h-full lg:min-h-0">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-border/50 px-4 py-3 sm:px-5">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2.5">
          <Link
            to={`/#template-${template.templateId}`}
            className="group/back -mx-1.5 inline-flex shrink-0 items-center gap-1.5 rounded-[var(--miravo-radius-tight)] px-1.5 py-1 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeftIcon
              className="size-3.5 transition-transform group-hover/back:-translate-x-0.5"
              aria-hidden
            />
            Factory
          </Link>
          <span aria-hidden className="text-sm text-muted-foreground/40">
            /
          </span>
          <h1
            aria-current="page"
            title={template.templateId}
            className="truncate font-heading text-base font-medium tracking-tight"
          >
            {template.templateName}
          </h1>
          <span className="flex shrink-0 items-center gap-1.5 pl-1">
            <span aria-hidden className={cn("size-1.5 rounded-full", status.dot)} />
            <span className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              {status.label}
            </span>
          </span>
        </nav>
        <div className="flex items-center gap-2">
          <RunControls speed={speed} />
          {stableIds !== null && <InspectorToggle panel={inspector} />}
        </div>
      </header>

      {stableIds === null ? (
        resolution.status === "pending" ? (
          <div className="flex-1" />
        ) : (
          <Notice title="Layout does not match" body={entry.mismatch} />
        )
      ) : (
        <FloorSplit
          panel={inspector}
          canvas={
            <FloorCanvas
              layout={entry.layout}
              ids={stableIds}
              caption={entry.caption}
              feed={feed}
              things={things}
              selected={thing?.key ?? null}
              onSelect={selectOnFloor}
              onRuntime={setRuntime}
            />
          }
          inspector={
            <aside
              ref={asideRef}
              className="flex min-w-0 flex-1 scroll-mt-2 flex-col border-border/50 border-t lg:min-h-0 lg:border-t-0"
            >
              <Tabs
                value={tab}
                onValueChange={setTab}
                className="flex flex-1 flex-col gap-0 lg:min-h-0"
              >
                <TabsList
                  variant="line"
                  className="sticky top-0 z-10 h-10! w-full shrink-0 justify-start gap-0.5 border-b border-border/50 bg-background px-3 lg:static"
                >
                  <TabsTrigger ref={inspectTab} value="inspect" className="px-2.5 text-xs">
                    {thing ? "Inspector" : (entry.tab ?? "Line")}
                  </TabsTrigger>
                  <TabsTrigger value="activity" className="px-2.5 text-xs">
                    Activity
                  </TabsTrigger>
                  {Presenter && (
                    <TabsTrigger ref={presenterTab} value="presenter" className="px-2.5 text-xs">
                      Presenter
                    </TabsTrigger>
                  )}
                </TabsList>
                {Presenter && (
                  <TabsContent value="presenter" className="flex-1 lg:min-h-0 lg:overflow-y-auto">
                    <Presenter operator={username} />
                  </TabsContent>
                )}
                <TabsContent value="inspect" className="flex-1 lg:min-h-0 lg:overflow-y-auto">
                  {thing === null ? (
                    entry.Overview ? (
                      <entry.Overview
                        things={things}
                        status={statusOf}
                        onSelect={(key) => select(key)}
                      />
                    ) : (
                      <LinePanel things={things} line={line} onSelect={(key) => select(key)} />
                    )
                  ) : (
                    <AssetPanel
                      key={thing.key}
                      thing={thing}
                      assetId={thing.assetId}
                      line={line}
                      status={statusOf}
                      back={entry.tab ?? "Line"}
                      onBack={() => select(null)}
                    />
                  )}
                </TabsContent>
                <TabsContent value="activity" className="flex-1 lg:min-h-0 lg:overflow-y-auto">
                  <ActivityPanel
                    assetIds={new Set(template.assetIds)}
                    nameOf={nameOf}
                    onSelect={(id) => select(id)}
                  />
                </TabsContent>
              </Tabs>
            </aside>
          }
        />
      )}
    </div>
  );
}

export { FloorPage };
