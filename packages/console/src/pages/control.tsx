import { MIRAVO_VERSION } from "@miravo/shared";
import {
  GaugeIcon,
  OctagonAlertIcon,
  RadioTowerIcon,
  RocketIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ConsolePanel, PillLabel, StatusPill } from "@/components/console-panel";
import { ProtocolCard } from "@/components/protocol-card";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { useEngineStore } from "@/stores/engine-store";
import { FaultLabStation } from "./control-stations";
import { EngineVitals } from "./control-vitals";

function GatewayStatusPill({
  enabled,
  total,
}: {
  readonly enabled: number;
  readonly total: number;
}) {
  const tone = total === 0 ? "off" : enabled === 0 ? "idle" : "live";
  return (
    <StatusPill tone={tone}>
      <span className="font-mono font-semibold tabular-nums text-foreground">{enabled}</span>
      <span className="mx-1 text-muted-foreground/60">/</span>
      <span className="font-mono tabular-nums">{total}</span>
      <span className="ml-1.5" />
      <PillLabel>active</PillLabel>
    </StatusPill>
  );
}

function ProtocolGateway() {
  const { availableAdapters, adapterMetrics } = useEngineStore(
    useShallow((s) => ({
      availableAdapters: s.availableAdapters,
      adapterMetrics: s.adapterMetrics,
    })),
  );
  const enabledCount = availableAdapters.filter((a) => a.enabled).length;

  return (
    <ConsolePanel
      icon={RadioTowerIcon}
      title="Protocol Gateway"
      description="Northbound adapters publishing engine telemetry to external systems."
      aside={<GatewayStatusPill enabled={enabledCount} total={availableAdapters.length} />}
      bodyClassName="p-0"
    >
      {availableAdapters.length > 0 && (
        <div className="flex flex-col gap-2 px-4 py-4">
          <AnimatePresence>
            {availableAdapters.map((adapter, i) => {
              const metrics = adapterMetrics.find((m) => m.name === adapter.name)?.metrics;
              return (
                <motion.div
                  key={adapter.name}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ type: "spring", stiffness: 380, damping: 30, delay: i * 0.05 }}
                >
                  <ProtocolCard adapter={adapter} metrics={metrics} />
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      <div
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/60 bg-background/40 px-4 py-2.5"
        role="status"
        aria-label="Upcoming protocol adapters"
      >
        <div className="flex shrink-0 items-center gap-1.5">
          <RocketIcon className="size-3 text-muted-foreground/70" aria-hidden />
          <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
            Roadmap
          </span>
        </div>
        <span className="font-mono text-[10px] leading-[15px] tracking-tight text-muted-foreground">
          More protocols to come
        </span>
      </div>
    </ConsolePanel>
  );
}

function DangerZone() {
  const { assets, templates } = useEngineStore(
    useShallow((s) => ({ assets: s.assets, templates: s.templates })),
  );
  const commandMutation = useEngineCommandMutation();
  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [resetInFlight, setResetInFlight] = useState(false);

  return (
    <div className="flex min-w-0 flex-col">
      <Card className="min-w-0">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider">
            <OctagonAlertIcon className="size-3.5 text-muted-foreground" aria-hidden />
            Danger Zone
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border p-3 @2xl/main:flex-row @2xl/main:items-center @2xl/main:justify-between">
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-medium text-foreground">Reset factory</p>
              <p className="text-xs text-muted-foreground">
                Unloads {templates.length} template{templates.length === 1 ? "" : "s"} and removes{" "}
                {assets.length} asset{assets.length === 1 ? "" : "s"}, including standalone ones.
              </p>
            </div>
            <Button
              className="min-h-11 w-full shrink-0 touch-manipulation @2xl/main:w-auto sm:min-h-7"
              variant="destructive"
              size="sm"
              onClick={() => setResetDialogOpen(true)}
            >
              Reset
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset Factory</DialogTitle>
            <DialogDescription>
              Unloads every template and removes every asset, including standalone ones. With
              persistence on, the empty factory is saved and stays empty after a restart.
            </DialogDescription>
          </DialogHeader>
          <RuntimeCommandNotice />
          <DialogFooter>
            <Button
              variant="outline"
              className="min-h-11 w-full touch-manipulation sm:min-h-8 sm:w-auto"
              onClick={() => setResetDialogOpen(false)}
              disabled={resetInFlight}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="min-h-11 w-full touch-manipulation sm:min-h-8 sm:w-auto"
              disabled={commandMutation.isDisabled || resetInFlight}
              onClick={async () => {
                setResetInFlight(true);
                try {
                  await commandMutation.mutateAsync({ type: "resetFactory" });
                  setResetDialogOpen(false);
                } catch {
                } finally {
                  setResetInFlight(false);
                }
              }}
            >
              {resetInFlight ? "Resetting..." : "Confirm Reset"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ControlPage() {
  const [activeTab, setActiveTab] = useQueryState(
    "tab",
    parseAsStringLiteral(["monitor", "operate"] as const).withDefault("monitor"),
  );

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-screen-2xl flex-col gap-5 p-4 sm:gap-6 sm:p-6">
      <div className="flex flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="font-heading text-2xl font-semibold tracking-tight">Mission Control</h1>
          <Badge
            variant="outline"
            title={`Miravo version ${MIRAVO_VERSION}`}
            className="font-mono text-[10px] leading-none text-muted-foreground"
          >
            v{MIRAVO_VERSION}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Engine telemetry, protocol management, and fault operations.
        </p>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          void setActiveTab(value as "monitor" | "operate");
        }}
        className="min-h-0 flex-1"
      >
        <div className="shrink-0 overflow-x-auto">
          <TabsList variant="line" className="h-10! min-w-max gap-0.5">
            <TabsTrigger value="monitor" className="gap-1.5 px-3 text-sm">
              <GaugeIcon className="size-3.5 shrink-0" />
              Monitor
            </TabsTrigger>
            <TabsTrigger value="operate" className="gap-1.5 px-3 text-sm">
              <SlidersHorizontalIcon className="size-3.5 shrink-0" />
              Operate
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="monitor" className="flex-1 py-2">
          <motion.div
            key="monitor"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="flex flex-col gap-5 sm:gap-6"
          >
            <EngineVitals />
            <ProtocolGateway />
          </motion.div>
        </TabsContent>

        <TabsContent value="operate" className="flex-1 py-2">
          <motion.div
            key="operate"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            className="grid min-h-0 min-w-0 grid-cols-1 items-start gap-5 @2xl/main:grid-cols-2 @2xl/main:gap-4"
          >
            <FaultLabStation />
            <DangerZone />
          </motion.div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

export { ControlPage };
