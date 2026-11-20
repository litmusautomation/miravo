import type { IntegrationExposedPorts } from "@miravo/shared";
import { DownloadIcon, Loader2Icon } from "lucide-react";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { ExportDescription } from "@/components/deploy-tab-shell";
import type { PortInputs } from "@/components/exposed-ports-fields";
import {
  ExposedPortsFields,
  mergePortInputs,
  PORT_PROTOCOLS,
} from "@/components/exposed-ports-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AdminRoutes, fetchText } from "@/lib/api";
import {
  DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME,
  fetchLeDtJson,
  fetchLeTemplateJson,
} from "@/lib/le-dt-export";
import { SOURCE_HOST_MIRAVO_DESCRIPTION, SOURCE_HOST_MIRAVO_LABEL } from "@/lib/source-host-miravo";

interface ExportTabProps {
  readonly kind: "model" | "template";
  /** Model name or template ID */
  readonly id: string;
  /** YAML endpoint path (e.g. /catalog/models/pump/yaml) */
  readonly yamlPath: string;
  readonly yamlFilename: string;
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  toast.success(`Exported ${filename}`);
}

function ExportTab({ kind, id, yamlPath, yamlFilename }: ExportTabProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sourceHostname, setSourceHostname] = useState(DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME);
  const [portsOpen, setPortsOpen] = useState(false);
  const [portInputs, setPortInputs] = useState<PortInputs>({});
  const [exportingTemplate, setExportingTemplate] = useState(false);

  const exportYaml = useCallback(async () => {
    try {
      const yaml = await fetchText(
        yamlPath,
        kind === "model" ? AdminRoutes.catalogModelYaml : AdminRoutes.catalogTemplateYaml,
      );
      saveBlob(new Blob([yaml], { type: "text/yaml" }), yamlFilename);
    } catch {
      toast.error("Failed to export YAML");
    }
  }, [kind, yamlPath, yamlFilename]);

  const exportLeModel = useCallback(async () => {
    try {
      const json = await fetchLeDtJson(id);
      saveBlob(new Blob([json], { type: "application/json" }), `${id}.le-dt.json`);
    } catch {
      toast.error("Failed to export integration format");
    }
  }, [id]);

  const exportLeTemplate = useCallback(
    async (host: string, exposedPorts: IntegrationExposedPorts | undefined) => {
      try {
        const trimmed = host.trim();
        const blob = await fetchLeTemplateJson(id, {
          host: trimmed.length > 0 ? trimmed : DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME,
          exposedPorts,
        });
        saveBlob(blob, `${id}.le-template.json`);
        return true;
      } catch {
        toast.error("Failed to export integration format");
        return false;
      }
    },
    [id],
  );

  const openTemplateDialog = useCallback(() => {
    setSourceHostname(DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME);
    setPortInputs({});
    setPortsOpen(false);
    setDialogOpen(true);
  }, []);

  const confirmTemplateExport = useCallback(async () => {
    const exposedPorts = mergePortInputs(undefined, portInputs, PORT_PROTOCOLS);
    if (!exposedPorts) {
      setPortsOpen(true);
      return;
    }
    setExportingTemplate(true);
    try {
      if (await exportLeTemplate(sourceHostname, exposedPorts)) setDialogOpen(false);
    } finally {
      setExportingTemplate(false);
    }
  }, [portInputs, sourceHostname, exportLeTemplate]);

  const rows = [
    {
      key: "source-yaml",
      label: kind === "model" ? "Source YAML (.asset.yaml)" : "Source YAML (.miravo.yaml)",
      onDownload: () => void exportYaml(),
    },
    {
      key: "litmus-edge",
      label: kind === "model" ? "Litmus Edge Digital Twin (JSON)" : "Litmus Edge template (JSON)",
      onDownload: kind === "model" ? () => void exportLeModel() : openTemplateDialog,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-2">
      {rows.map((row) => (
        <div
          key={row.key}
          className="flex flex-col gap-2 rounded-[var(--miravo-radius-stadium-sm)] border border-border/60 p-3"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-foreground">{row.label}</span>
            <Button
              variant="outline"
              size="sm"
              className="h-8 shrink-0 gap-1.5 text-xs"
              aria-label={`Download ${row.label}`}
              onClick={row.onDownload}
            >
              <DownloadIcon className="size-3.5" aria-hidden />
              Download
            </Button>
          </div>
          <p className="text-[11px] leading-snug text-foreground/70">
            <ExportDescription format={row.key} kind={kind} />
          </p>
        </div>
      ))}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Download Litmus Edge Template</DialogTitle>
            <DialogDescription>{SOURCE_HOST_MIRAVO_DESCRIPTION}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-1">
            <Label htmlFor="export-source-host">{SOURCE_HOST_MIRAVO_LABEL}</Label>
            <Input
              id="export-source-host"
              value={sourceHostname}
              onChange={(e) => setSourceHostname(e.target.value)}
              placeholder={DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME}
              autoComplete="off"
              className="font-mono text-sm"
            />
            <p className="text-[11px] leading-snug text-muted-foreground">
              Use an IP or hostname reachable from Litmus Edge (e.g.{" "}
              <span className="font-mono">{DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME}</span> for Docker
              bridge).
            </p>
            <ExposedPortsFields
              open={portsOpen}
              onOpenChange={setPortsOpen}
              protocols={PORT_PROTOCOLS}
              values={portInputs}
              onChange={setPortInputs}
              hint="Enter the host port Litmus Edge should dial. Leave blank to use Miravo's own port."
            />
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setDialogOpen(false)}
              disabled={exportingTemplate}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="gap-1.5"
              onClick={() => void confirmTemplateExport()}
              disabled={exportingTemplate}
              aria-busy={exportingTemplate}
            >
              {exportingTemplate ? (
                <Loader2Icon className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <DownloadIcon className="size-3.5" aria-hidden />
              )}
              Download
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export { ExportTab };
