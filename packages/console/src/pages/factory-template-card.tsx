import type { CatalogTemplate, LoadedTemplate } from "@miravo/shared";
import { ADMIN_USERNAME } from "@miravo/shared/admin";
import { useQuery } from "@tanstack/react-query";
import { BoxesIcon, EyeIcon, FactoryIcon, PresentationIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { PillLabel, StatusPill } from "@/components/console-panel";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { TemplateInspectSheet } from "@/components/template-inspect-sheet";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePresenterStatus } from "@/floor/layouts/acme-detroit/use-presenter";
import { floorHref, hasFloor } from "@/floor/layouts/registry";
import { useAuth } from "@/hooks/use-auth";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import {
  BLUEPRINT_INSPECT_BUTTON_CLASS,
  CATALOG_TEMPLATE_CARD_SHELL,
} from "@/lib/blueprint-card-classes";
import { CatalogTemplateGlyph } from "@/lib/catalog-template-icons";
import { factoryAssetsHref } from "@/lib/factory-assets-href";
import { assetHealth } from "@/lib/factory-lines";
import { formatKebabCase } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { type AssetSummary, useEngineStore } from "@/stores/engine-store";

function UnloadDialog({
  template,
  open,
  onOpenChange,
}: {
  readonly template: LoadedTemplate;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const commandMutation = useEngineCommandMutation();
  const [inFlight, setInFlight] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Unload {template.templateName}</DialogTitle>
          <DialogDescription>
            Removes its {template.assetIds.length} asset
            {template.assetIds.length === 1 ? "" : "s"}. Standalone assets stay.
          </DialogDescription>
        </DialogHeader>
        <RuntimeCommandNotice />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={inFlight}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={commandMutation.isDisabled || inFlight}
            onClick={async () => {
              setInFlight(true);
              try {
                await commandMutation.mutateAsync({
                  type: "unloadTemplate",
                  templateId: template.templateId,
                });
                onOpenChange(false);
              } catch {
              } finally {
                setInFlight(false);
              }
            }}
          >
            Unload
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Count({ value, label }: { readonly value: number; readonly label: string }) {
  return (
    <span>
      <span className="text-foreground">{value}</span> {label}
      {value === 1 ? "" : "s"}
    </span>
  );
}

function faultedModels(template: LoadedTemplate, assets: readonly AssetSummary[]): string[] {
  const owned = new Set(template.assetIds);
  const names = new Set<string>();
  for (const a of assets) {
    if (owned.has(a.id) && assetHealth(a) !== "healthy") names.add(formatKebabCase(a.model));
  }
  return [...names];
}

function DetroitPresenterLink() {
  const { username, isLoading } = useAuth();
  const admin = !isLoading && username === ADMIN_USERNAME;
  const status = usePresenterStatus(admin);
  if (!admin || !status.isSuccess || !status.data.enabled || !status.data.runId) return null;
  return (
    <Link
      to={`${floorHref("acme-detroit")}#presenter`}
      className={buttonVariants({ variant: "outline", className: "max-lg:min-h-11" })}
    >
      <PresentationIcon data-icon="inline-start" aria-hidden />
      Open Detroit presenter
    </Link>
  );
}

function FactoryTemplateCard({
  template,
  highlighted = false,
}: {
  readonly template: LoadedTemplate;
  readonly highlighted?: boolean;
}) {
  const { assets, engineState } = useEngineStore(
    useShallow((s) => ({ assets: s.assets, engineState: s.engineState })),
  );
  const floor = useEngineStore((s) => hasFloor(template.templateId, template.assetIds, s));
  const catalogQuery = useQuery({
    queryKey: queryKeys.catalog.templates(),
    queryFn: () => fetchJSON<CatalogTemplate[]>("/catalog/templates", AdminRoutes.catalogTemplates),
  });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const description = catalogQuery.data?.find((t) => t.id === template.templateId)?.description;
  const owned = new Set(template.assetIds);
  const faulted = assets.filter((a) => owned.has(a.id) && assetHealth(a) !== "healthy").length;
  const faultedNames = faulted > 0 ? faultedModels(template, assets) : [];
  const lineCount = template.areas.reduce((n, a) => n + a.lines.length, 0);

  return (
    <section
      id={`template-${template.templateId}`}
      aria-label={template.templateName}
      className={cn(
        CATALOG_TEMPLATE_CARD_SHELL,
        "flex scroll-mt-4 flex-col gap-4 p-5 transition-shadow",
        highlighted && "ring-2 ring-ring",
      )}
    >
      <header className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-[var(--miravo-radius-stadium-sm)] bg-primary/10 text-primary">
          <CatalogTemplateGlyph id={template.templateId} className="size-5" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2
            title={template.templateName}
            className="truncate font-heading text-sm font-semibold uppercase tracking-wide"
          >
            {template.templateName}
          </h2>
          <span className="truncate font-mono text-[10px] text-muted-foreground">
            {template.templateId}
          </span>
        </div>
        {faulted > 0 ? (
          <StatusPill tone="fault">
            <span className="font-mono font-semibold tabular-nums text-foreground">{faulted}</span>{" "}
            <PillLabel>faulted</PillLabel>
          </StatusPill>
        ) : (
          <StatusPill tone={engineState === "running" ? "live" : "idle"}>
            <PillLabel>{engineState === "running" ? "running" : "paused"}</PillLabel>
          </StatusPill>
        )}
      </header>

      {description ? (
        <p
          title={description}
          className="line-clamp-2 text-pretty text-xs leading-relaxed text-muted-foreground"
        >
          {description}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-mono text-[11px] text-muted-foreground">
        <Count value={template.areas.length} label="area" />
        <Count value={lineCount} label="line" />
        <Count value={template.assetIds.length} label="asset" />
        <Count value={template.models.length} label="model" />
      </div>

      {faultedNames.length > 0 ? (
        <Link
          to={factoryAssetsHref({ template: template.templateId, status: "faulted" })}
          className="flex min-w-0 items-center gap-2 rounded-[var(--miravo-radius-tight)] border border-destructive/30 bg-destructive/8 px-2.5 py-1.5 text-xs text-destructive outline-none transition-colors hover:border-destructive/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">
            <span className="font-medium">{faulted} faulted:</span> {faultedNames.join(", ")}
          </span>
        </Link>
      ) : null}

      {floor && template.templateId === "acme-detroit" && <DetroitPresenterLink />}
      <footer className="mt-auto flex items-center gap-2 border-t border-border/30 pt-3">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={BLUEPRINT_INSPECT_BUTTON_CLASS}
          onClick={() => setInspecting(true)}
        >
          <EyeIcon className="size-3.5" aria-hidden />
          Inspect
        </Button>
        {floor && (
          <Link
            to={floorHref(template.templateId)}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            <FactoryIcon className="size-3.5" aria-hidden />
            Open floor
          </Link>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto text-muted-foreground hover:bg-destructive/12 hover:text-destructive"
          onClick={() => setConfirmOpen(true)}
        >
          Unload
        </Button>
      </footer>
      <UnloadDialog template={template} open={confirmOpen} onOpenChange={setConfirmOpen} />
      <TemplateInspectSheet
        templateId={inspecting ? template.templateId : null}
        onClose={() => setInspecting(false)}
        live={{ assetIds: template.assetIds, models: template.models }}
        actions={
          <Link
            to={factoryAssetsHref({ template: template.templateId })}
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            <BoxesIcon className="size-3.5" aria-hidden />
            View assets
          </Link>
        }
        fallbackTitle={template.templateName}
      />
    </section>
  );
}

export { FactoryTemplateCard };
