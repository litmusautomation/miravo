import type {
  IntegrationApplyScope,
  IntegrationCleanupInstances,
  IntegrationExposedPorts,
} from "@miravo/shared";

const LE_APPLY_SCOPES = [
  "devices",
  "models",
  "assets",
] as const satisfies readonly IntegrationApplyScope[];
const LE_CLEANUP_SCOPES = [
  "assets",
  "models",
  "devices",
] as const satisfies readonly IntegrationApplyScope[];

type LEScope = IntegrationApplyScope;

interface ApplyConfirmResult {
  readonly scope: readonly IntegrationApplyScope[];
  readonly ifUnmanaged?: "fail" | "skip" | undefined;
  readonly exposedPorts?: IntegrationExposedPorts | undefined;
  /** Cleanup only: whose resources to remove. */
  readonly instances?: IntegrationCleanupInstances | undefined;
}

const SCOPE_LABELS: Record<LEScope, string> = {
  devices: "DeviceHub devices",
  models: "Digital Twins models",
  assets: "Digital Twins instances",
};

const SCOPE_HINTS: Record<LEScope, { apply: string; cleanup: string }> = {
  devices: {
    apply: "DeviceHub device records and settings on Litmus Edge.",
    cleanup: "Remove DeviceHub device records managed from Miravo.",
  },
  models: {
    apply: "Digital Twins model definitions synced to the integration.",
    cleanup: "Remove Digital Twins model definitions created by Miravo.",
  },
  assets: {
    apply: "Digital Twins instances bound to DeviceHub devices.",
    cleanup: "Remove Digital Twins instances deployed for this target.",
  },
};

const LITMUS_EDGE_API_TOOLTIP = "Miravo calls this API.";

export type { ApplyConfirmResult, LEScope };
export { LE_APPLY_SCOPES, LE_CLEANUP_SCOPES, LITMUS_EDGE_API_TOOLTIP, SCOPE_HINTS, SCOPE_LABELS };
