import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

function ExportDescription({
  format,
  kind,
}: {
  readonly format: string;
  readonly kind: "model" | "template";
}) {
  if (format === "source-yaml") {
    return kind === "model"
      ? "Raw asset model definition. Edit locally, version-control, or use as input for the CLI."
      : "Raw factory definition with topology and namespace. Edit, share, or apply via CLI.";
  }
  if (format === "litmus-edge") {
    return kind === "model"
      ? "Litmus Edge Digital Twin JSON for manual import via the Litmus Edge UI."
      : "Litmus Edge template JSON (DeviceHub devices + Digital Twins). Import directly via the Litmus Edge UI.";
  }
  return "Select a format to download.";
}

function EdgePanelShell({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn(
        "max-h-[min(36rem,75vh)] min-h-0 overflow-y-auto rounded-[var(--miravo-radius-stadium-sm)] border border-border/60 p-4 sm:p-5",
        className,
      )}
    >
      {children}
    </div>
  );
}

export { EdgePanelShell, ExportDescription };
