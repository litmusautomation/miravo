import { type LucideIcon, ServerIcon } from "lucide-react";
import type { ComponentType } from "react";
import { LitmusEdgeIntegration } from "@/components/litmus-edge-integration";
import { LitmusEdgeSummary } from "@/components/litmus-edge-summary";
import type { AvailableIntegrationId } from "@/lib/integration-targets";

interface IntegrationModule {
  readonly icon: LucideIcon;
  readonly Panel: ComponentType;
  readonly Summary: ComponentType;
}

const INTEGRATION_MODULES: Readonly<Record<AvailableIntegrationId, IntegrationModule>> = {
  "litmus-edge": { icon: ServerIcon, Panel: LitmusEdgeIntegration, Summary: LitmusEdgeSummary },
};

export { INTEGRATION_MODULES };
