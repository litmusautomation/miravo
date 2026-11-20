export const INTEGRATION_TARGETS = [
  {
    id: "litmus-edge",
    label: "Litmus Edge",
    exportLabel: "Litmus Edge",
    shortCode: "LE",
    status: "available",
  },
  {
    id: "azure-dtdl",
    label: "Azure Digital Twins (DTDL)",
    exportLabel: "Azure Digital Twins (DTDL)",
    shortCode: "AZ",
    status: "coming-soon",
  },
  {
    id: "aws-sitewise",
    label: "AWS IoT SiteWise",
    exportLabel: "AWS IoT SiteWise",
    shortCode: "AWS",
    status: "coming-soon",
  },
  {
    id: "ignition-udt",
    label: "Ignition UDT",
    exportLabel: "Ignition UDT",
    shortCode: "IGN",
    status: "coming-soon",
  },
] as const;

export type IntegrationTarget = (typeof INTEGRATION_TARGETS)[number];
export type IntegrationTargetId = IntegrationTarget["id"];

export const AVAILABLE_INTEGRATION_TARGETS = INTEGRATION_TARGETS.filter(
  (integration): integration is Extract<IntegrationTarget, { readonly status: "available" }> =>
    integration.status === "available",
);

export type AvailableIntegrationId = (typeof AVAILABLE_INTEGRATION_TARGETS)[number]["id"];

export const COMING_SOON_INTEGRATION_TARGETS = INTEGRATION_TARGETS.filter(
  (integration): integration is Extract<IntegrationTarget, { readonly status: "coming-soon" }> =>
    integration.status === "coming-soon",
);

export const CURRENT_INTEGRATION_TARGET =
  AVAILABLE_INTEGRATION_TARGETS[0] ?? INTEGRATION_TARGETS[0];
