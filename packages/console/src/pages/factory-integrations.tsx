import { PlugIcon } from "lucide-react";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { INTEGRATION_MODULES } from "@/components/integration-modules";
import {
  AVAILABLE_INTEGRATION_TARGETS,
  type AvailableIntegrationId,
  COMING_SOON_INTEGRATION_TARGETS,
  CURRENT_INTEGRATION_TARGET,
} from "@/lib/integration-targets";
import { cn } from "@/lib/utils";

const AVAILABLE_IDS = AVAILABLE_INTEGRATION_TARGETS.map((i) => i.id);

const CHIP_CLASS =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-[var(--miravo-radius-pill)] border px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring";

function FactoryIntegrations() {
  const [selected, setSelected] = useQueryState(
    "integration",
    parseAsStringLiteral(AVAILABLE_IDS).withDefault(
      CURRENT_INTEGRATION_TARGET.id as AvailableIntegrationId,
    ),
  );
  const { Panel } = INTEGRATION_MODULES[selected];

  return (
    <div className="flex flex-col gap-5">
      <nav aria-label="Integrations" className="flex flex-wrap gap-2">
        {AVAILABLE_INTEGRATION_TARGETS.map((integration) => {
          const { icon: Icon } = INTEGRATION_MODULES[integration.id];
          const active = integration.id === selected;
          return (
            <button
              key={integration.id}
              type="button"
              aria-pressed={active}
              onClick={() => void setSelected(integration.id)}
              className={cn(
                CHIP_CLASS,
                active
                  ? "border-primary/45 bg-primary/10 text-foreground"
                  : "border-border/60 text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground",
              )}
            >
              <Icon className={cn("size-3.5", active && "text-primary")} aria-hidden />
              {integration.label}
            </button>
          );
        })}
        {COMING_SOON_INTEGRATION_TARGETS.map((integration) => (
          <span
            key={integration.id}
            aria-disabled
            className={cn(
              CHIP_CLASS,
              "cursor-default border-dashed border-border/60 text-muted-foreground/70",
            )}
          >
            <PlugIcon className="size-3.5" aria-hidden />
            {integration.label}
            <span className="text-[10px] uppercase tracking-[0.14em]">Soon</span>
          </span>
        ))}
      </nav>
      <Panel />
    </div>
  );
}

export { FactoryIntegrations };
