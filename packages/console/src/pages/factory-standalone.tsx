import { BoxesIcon, ComponentIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import { AssetChip } from "@/components/factory-station-chain";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  BLUEPRINT_INSPECT_BUTTON_CLASS,
  CATALOG_TEMPLATE_CARD_SHELL,
} from "@/lib/blueprint-card-classes";
import { factoryAssetsHref } from "@/lib/factory-assets-href";
import { assetHealth } from "@/lib/factory-lines";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const PREVIEW_LIMIT = 24;

function FactoryStandalone() {
  const { assets, templates } = useEngineStore(
    useShallow((s) => ({ assets: s.assets, templates: s.templates })),
  );
  const [showAll, setShowAll] = useState(false);
  const owned = new Set(templates.flatMap((t) => t.assetIds));
  const standalone = assets.filter((a) => !owned.has(a.id));
  if (standalone.length === 0) return null;
  const visible = showAll ? standalone : standalone.slice(0, PREVIEW_LIMIT);

  return (
    <section
      aria-label="Standalone assets"
      className={cn(CATALOG_TEMPLATE_CARD_SHELL, "flex flex-col gap-4 p-5")}
    >
      <header className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-[var(--miravo-radius-stadium-sm)] bg-primary/10 text-primary">
          <ComponentIcon className="size-5" aria-hidden />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate font-heading text-sm font-semibold uppercase tracking-wide">
            Standalone assets
          </h2>
          <span className="text-xs text-foreground/75">
            Spawned from a model, outside any template.
          </span>
        </div>
      </header>

      <ul className="flex flex-wrap gap-1.5">
        {visible.map((a) => (
          <li key={a.id}>
            <AssetChip
              group={{ model: a.model, ids: [a.id], health: assetHealth(a) }}
              label={a.id}
            />
          </li>
        ))}
        {standalone.length > PREVIEW_LIMIT && (
          <li>
            <Button size="xs" variant="ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show fewer" : `+${standalone.length - PREVIEW_LIMIT} more`}
            </Button>
          </li>
        )}
      </ul>

      <div className="mt-auto font-mono text-[11px] text-muted-foreground">
        <span className="text-foreground">{standalone.length}</span> asset
        {standalone.length === 1 ? "" : "s"}
      </div>

      <footer className="flex items-center gap-2 border-t border-border/30 pt-3">
        <Link
          to={factoryAssetsHref({ standalone: true })}
          className={cn(
            buttonVariants({ size: "sm", variant: "outline" }),
            BLUEPRINT_INSPECT_BUTTON_CLASS,
          )}
        >
          <BoxesIcon className="size-3.5" aria-hidden />
          View assets
        </Link>
        <Link
          to="/models"
          className={cn(
            buttonVariants({ size: "sm", variant: "ghost" }),
            "ml-auto text-muted-foreground",
          )}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          Spawn asset
        </Link>
      </footer>
    </section>
  );
}

export { FactoryStandalone };
