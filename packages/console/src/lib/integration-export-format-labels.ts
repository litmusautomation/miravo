import { INTEGRATION_TARGETS } from "@/lib/integration-targets";

const INTEGRATION_EXPORT_FORMAT_LABELS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    INTEGRATION_TARGETS.map((integration) => [integration.id, integration.exportLabel]),
  ),
  "source-yaml": "Source YAML",
};

/** Renders the trigger label for Base UI Select (it may otherwise show the raw value slug). */
export function formatIntegrationExportSelectLabel(value: unknown): string {
  if (value == null || value === "") {
    return "Select integration";
  }
  if (typeof value === "string") {
    return INTEGRATION_EXPORT_FORMAT_LABELS[value] ?? value;
  }
  return "Select integration";
}
