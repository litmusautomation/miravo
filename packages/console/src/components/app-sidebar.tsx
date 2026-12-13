import type { CatalogModel, CatalogTemplate } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import {
  ActivityIcon,
  ArrowLeftToLineIcon,
  ArrowRightToLineIcon,
  BoxIcon,
  ChevronRightIcon,
  CircleDotIcon,
  LayersIcon,
  LayoutDashboardIcon,
  PlugIcon,
  RadioTowerIcon,
  SlidersHorizontalIcon,
  ZapIcon,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { ModelGroupHealthBar } from "@/components/app-sidebar-model-health-bar";
import { TransitionNavLink } from "@/components/transition-nav-link";
import { Badge } from "@/components/ui/badge";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { formatKebabCase, formatOperatingHours } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { preloadRoute } from "@/lib/route-preload";
import { NAV_FORWARD } from "@/lib/transition-types";
import { useAssetLabel } from "@/lib/use-asset-label";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const SIDEBAR_COUNT_BADGE =
  "inline-flex h-5 min-h-5 w-auto min-w-5 max-w-[3.5rem] shrink-0 items-center justify-center gap-0 rounded-full px-1.5 py-0 text-[10px] font-medium leading-none tabular-nums";

const SIDEBAR_SECTION_SEPARATOR =
  "my-1 shrink-0 mx-4 h-px border-0 bg-gradient-to-r from-transparent via-sidebar-border/55 to-transparent group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:!w-8";

const NAV_ITEMS = [
  { title: "Factory", path: "/", icon: LayoutDashboardIcon },
  { title: "Events", path: "/events", icon: ActivityIcon },
  { title: "Tags", path: "/tags", icon: RadioTowerIcon },
  { title: "Integrations", path: "/integrations", icon: PlugIcon },
  { title: "Control", path: "/control", icon: SlidersHorizontalIcon },
] as const;

const RUNNING_SECTION_EASE = [0.25, 1, 0.5, 1] as const;

function SidebarFooterToggle() {
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar();
  const railOpen = isMobile ? openMobile : open;
  if (isMobile && !openMobile) return null;
  const desktopCollapsed = !isMobile && !open;

  return (
    <SidebarMenu className="w-full items-center">
      <SidebarMenuItem className="flex w-full justify-center">
        <SidebarMenuButton
          type="button"
          size="sm"
          tooltip={desktopCollapsed ? "Expand sidebar" : undefined}
          className="h-7 min-h-7 w-full justify-center px-1.5 py-1 text-center text-sidebar-foreground/55 hover:bg-transparent hover:text-sidebar-foreground active:bg-transparent data-open:hover:bg-transparent group-data-[collapsible=icon]:!size-7 group-data-[collapsible=icon]:!min-h-7 group-data-[collapsible=icon]:!p-1.5 [&_svg]:size-3.5"
          aria-label={railOpen ? undefined : "Expand sidebar"}
          onClick={toggleSidebar}
        >
          {railOpen ? (
            <>
              <ArrowLeftToLineIcon />
              <span className="group-data-[collapsible=icon]:sr-only">Collapse sidebar</span>
            </>
          ) : (
            <ArrowRightToLineIcon />
          )}
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function AppSidebar() {
  const labelOf = useAssetLabel();
  const prefersReducedMotion = useReducedMotion();
  const { state: sidebarState } = useSidebar();
  const location = useLocation();
  const transitionNavigate = useTransitionNavigate();
  const { engineState, assets } = useEngineStore(
    useShallow((s) => ({
      engineState: s.engineState,
      assets: s.assets,
    })),
  );
  const [expandedModels, setExpandedModels] = useState<Set<string>>(new Set());
  const templatesCountQuery = useQuery({
    queryKey: queryKeys.catalog.templates(),
    queryFn: () => fetchJSON<CatalogTemplate[]>("/catalog/templates", AdminRoutes.catalogTemplates),
  });
  const modelsCountQuery = useQuery({
    queryKey: queryKeys.catalog.models(),
    queryFn: () => fetchJSON<CatalogModel[]>("/catalog/models", AdminRoutes.catalogModels),
  });

  const faultCount = useMemo(
    () => assets.reduce((sum, i) => sum + i.activeFaults.length, 0),
    [assets],
  );
  const simPaused = engineState === "paused";

  const modelGroups = useMemo(() => {
    const models = [...new Set(assets.map((i) => i.model))];
    return models.map((model) => {
      const modelAssets = assets.filter((i) => i.model === model);
      const quarantined = modelAssets.filter((i) => i.isQuarantined).length;
      const faulted = modelAssets.filter(
        (i) => !i.isQuarantined && i.activeFaults.length > 0,
      ).length;
      const healthy = modelAssets.length - faulted - quarantined;
      return {
        model,
        assets: modelAssets,
        count: modelAssets.length,
        healthy,
        faulted,
        quarantined,
        hasFaults: faulted > 0,
        hasQuarantined: quarantined > 0,
      };
    });
  }, [assets]);

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarContent className="overflow-hidden">
        <SidebarGroup className="shrink-0 px-2 py-0">
          <SidebarGroupLabel>Navigate</SidebarGroupLabel>
          <SidebarMenu>
            {NAV_ITEMS.map((item) => (
              <SidebarMenuItem key={item.path}>
                <SidebarMenuButton
                  tooltip={item.title}
                  isActive={location.pathname === item.path}
                  render={<TransitionNavLink to={item.path} />}
                >
                  <item.icon />
                  <span>{item.title}</span>
                </SidebarMenuButton>
                {item.title === "Events" && faultCount > 0 && (
                  <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-end pr-1">
                    <SidebarMenuBadge
                      className={cn(
                        SIDEBAR_COUNT_BADGE,
                        "relative top-auto right-auto text-destructive peer-hover/menu-button:text-destructive peer-data-active/menu-button:text-destructive bg-destructive/15",
                      )}
                    >
                      {faultCount}
                    </SidebarMenuBadge>
                  </div>
                )}
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>

        <SidebarSeparator className={SIDEBAR_SECTION_SEPARATOR} />

        <SidebarGroup className="shrink-0 px-2 py-1">
          <SidebarGroupLabel>Catalog</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Templates"
                isActive={location.pathname === "/catalog"}
                render={<TransitionNavLink to="/catalog" />}
              >
                <LayersIcon />
                <span>Templates</span>
              </SidebarMenuButton>
              <SidebarMenuBadge>
                <Badge
                  variant={templatesCountQuery.isError ? "destructive" : "secondary"}
                  className={SIDEBAR_COUNT_BADGE}
                  title={templatesCountQuery.isError ? "Could not load template count" : undefined}
                  aria-label={
                    templatesCountQuery.isError
                      ? "Template catalog count unavailable"
                      : `Templates: ${templatesCountQuery.data?.length ?? "unknown"} built-in`
                  }
                >
                  {templatesCountQuery.isError ? "!" : (templatesCountQuery.data?.length ?? "—")}
                </Badge>
              </SidebarMenuBadge>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Models"
                isActive={location.pathname === "/models"}
                render={<TransitionNavLink to="/models" />}
              >
                <BoxIcon />
                <span>Models</span>
              </SidebarMenuButton>
              <SidebarMenuBadge>
                <Badge
                  variant={modelsCountQuery.isError ? "destructive" : "secondary"}
                  className={SIDEBAR_COUNT_BADGE}
                  title={modelsCountQuery.isError ? "Could not load model count" : undefined}
                  aria-label={
                    modelsCountQuery.isError
                      ? "Model catalog count unavailable"
                      : `Models: ${modelsCountQuery.data?.length ?? "unknown"} built-in`
                  }
                >
                  {modelsCountQuery.isError ? "!" : (modelsCountQuery.data?.length ?? "—")}
                </Badge>
              </SidebarMenuBadge>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <AnimatePresence initial={false}>
            {sidebarState === "expanded" && (
              <motion.div
                key="sidebar-running-section"
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                initial={prefersReducedMotion ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        y: -4,
                        transition: { duration: 0.17, ease: RUNNING_SECTION_EASE },
                      }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { duration: 0.22, ease: RUNNING_SECTION_EASE }
                }
              >
                <SidebarSeparator className={SIDEBAR_SECTION_SEPARATOR} />

                <SidebarGroup className="flex min-h-0 flex-1 flex-col px-2 pt-1 pb-3">
                  <SidebarGroupLabel className={simPaused ? "text-warning" : undefined}>
                    {simPaused ? "Paused" : "Running"}
                  </SidebarGroupLabel>
                  <SidebarMenu className="no-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
                    {modelGroups.length > 0 ? (
                      modelGroups.map((group) => {
                        const expanded = expandedModels.has(group.model);
                        const modelAttention = group.hasQuarantined || group.hasFaults;
                        const okDot = simPaused ? "text-warning" : "text-success";
                        return (
                          <SidebarMenuItem key={group.model} className="min-w-0">
                            <SidebarMenuButton
                              type="button"
                              tooltip={formatKebabCase(group.model)}
                              aria-expanded={expanded}
                              className="h-8 pr-9"
                              onClick={() => {
                                setExpandedModels((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(group.model)) next.delete(group.model);
                                  else next.add(group.model);
                                  return next;
                                });
                              }}
                            >
                              <ChevronRightIcon
                                className={`size-3 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`}
                              />
                              <CircleDotIcon className={`size-3 shrink-0 ${okDot}`} />
                              <span
                                className="truncate text-xs"
                                title={formatKebabCase(group.model)}
                              >
                                {formatKebabCase(group.model)}
                              </span>
                            </SidebarMenuButton>
                            <SidebarMenuBadge>
                              <Badge
                                variant={modelAttention ? "destructive" : "secondary"}
                                className={SIDEBAR_COUNT_BADGE}
                              >
                                {group.count}
                              </Badge>
                            </SidebarMenuBadge>
                            <ModelGroupHealthBar
                              healthy={group.healthy}
                              faulted={group.faulted}
                              quarantined={group.quarantined}
                              total={group.count}
                              factoryPaused={simPaused}
                            />
                            {expanded && (
                              <SidebarMenu className="min-w-0 overflow-hidden py-1 pr-2 pl-5">
                                {group.assets.map((inst) => {
                                  const hasFault = inst.activeFaults.length > 0;
                                  const assetAttention = inst.isQuarantined || hasFault;
                                  const fullName = labelOf(inst.id).label;
                                  const assetOkDot = assetAttention
                                    ? "text-destructive"
                                    : simPaused
                                      ? "text-warning"
                                      : "text-success";
                                  return (
                                    <SidebarMenuItem key={inst.id} className="min-w-0">
                                      <SidebarMenuButton
                                        tooltip={`${fullName} (${inst.id})`}
                                        className={
                                          assetAttention
                                            ? "h-auto rounded-[var(--miravo-radius-tight)] border border-destructive/45 py-1"
                                            : "h-auto py-1"
                                        }
                                        isActive={location.pathname === `/asset/${inst.id}`}
                                        onMouseEnter={() => preloadRoute(`/asset/${inst.id}`)}
                                        onClick={() => {
                                          transitionNavigate(`/asset/${inst.id}`, {
                                            transitionType: NAV_FORWARD,
                                          });
                                        }}
                                      >
                                        <CircleDotIcon
                                          className={`size-2 shrink-0 ${assetOkDot}`}
                                        />
                                        <div className="flex min-w-0 flex-col">
                                          <span
                                            className={`truncate text-[11px] leading-snug ${assetAttention ? "text-destructive" : simPaused ? "text-warning" : ""}`}
                                            title={`${fullName} (${inst.id})`}
                                          >
                                            {fullName}
                                          </span>
                                          <span className="truncate text-[10px] leading-snug text-muted-foreground">
                                            {hasFault ? (
                                              <span className="text-destructive">
                                                {inst.activeFaults[0]}
                                              </span>
                                            ) : (
                                              <>
                                                <span className="text-muted-foreground/90">
                                                  Operating age{" "}
                                                </span>
                                                {formatOperatingHours(inst.operatingHours)}
                                              </>
                                            )}
                                          </span>
                                        </div>
                                      </SidebarMenuButton>
                                    </SidebarMenuItem>
                                  );
                                })}
                              </SidebarMenu>
                            )}
                          </SidebarMenuItem>
                        );
                      })
                    ) : (
                      <SidebarMenuItem>
                        <SidebarMenuButton disabled className="h-8" tooltip="No assets">
                          <ZapIcon className="size-3 text-muted-foreground" />
                          <span className="text-xs text-muted-foreground">No assets</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )}
                  </SidebarMenu>
                </SidebarGroup>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </SidebarContent>

      <SidebarFooter className="mt-auto shrink-0 items-center px-2 py-1.5">
        <SidebarFooterToggle />
      </SidebarFooter>
    </Sidebar>
  );
}

export { AppSidebar };
