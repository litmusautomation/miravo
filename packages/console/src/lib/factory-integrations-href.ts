import type { AvailableIntegrationId } from "@/lib/integration-targets";

function factoryIntegrationsHref(integration?: AvailableIntegrationId): string {
  return integration ? `/?tab=integrations&integration=${integration}` : "/?tab=integrations";
}

export { factoryIntegrationsHref };
