import { ArrowRightIcon, ChevronRightIcon, PlugIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { ConsolePanel, PANEL_FOOTER_LINK_CLASS } from "@/components/console-panel";
import { INTEGRATION_MODULES } from "@/components/integration-modules";
import { factoryIntegrationsHref } from "@/lib/factory-integrations-href";
import {
  AVAILABLE_INTEGRATION_TARGETS,
  COMING_SOON_INTEGRATION_TARGETS,
} from "@/lib/integration-targets";

function FactoryIntegrationsSummary() {
  return (
    <ConsolePanel
      icon={PlugIcon}
      title="Integrations"
      description="Send this factory to the platforms you build on."
      bodyClassName="gap-1 px-2 py-2"
      footer={
        <Link to={factoryIntegrationsHref()} className={PANEL_FOOTER_LINK_CLASS}>
          Open integrations
          <ArrowRightIcon className="size-3" aria-hidden />
        </Link>
      }
    >
      {AVAILABLE_INTEGRATION_TARGETS.map((integration) => {
        const { icon: Icon, Summary } = INTEGRATION_MODULES[integration.id];
        return (
          <Link
            key={integration.id}
            to={factoryIntegrationsHref(integration.id)}
            className="group flex min-w-0 items-center gap-3 rounded-[var(--miravo-radius-tight)] px-2 py-2 outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon className="size-3.5 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{integration.label}</div>
              <Summary />
            </div>
            <ChevronRightIcon
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              aria-hidden
            />
          </Link>
        );
      })}
      <p className="px-2 pt-1 pb-0.5 text-[11px] text-muted-foreground">
        Coming soon: {COMING_SOON_INTEGRATION_TARGETS.map((i) => i.label).join(", ")}.
      </p>
    </ConsolePanel>
  );
}

export { FactoryIntegrationsSummary };
