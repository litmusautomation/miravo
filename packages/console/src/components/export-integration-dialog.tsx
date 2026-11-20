import { DownloadIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  COMING_SOON_INTEGRATION_TARGETS,
  CURRENT_INTEGRATION_TARGET,
} from "@/lib/integration-targets";
import type { ManifestTag } from "@/lib/le-export";
import { generateLeCsv } from "@/lib/le-export";

interface ExportIntegrationDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly tags: readonly ManifestTag[];
  readonly totalTags: number;
  readonly enabledProtocols: readonly string[];
  readonly selectedAsset?: string;
}

const PROTOCOL_LABELS: Record<string, string> = {
  mqtt: "MQTT",
  opcua: "OPC UA",
  modbus: "Modbus",
  sparkplug: "Sparkplug B (unavailable for Litmus Edge)",
  s7: "Siemens S7",
};

type IntegrationId = typeof CURRENT_INTEGRATION_TARGET.id;

const ACTIVE_INTEGRATIONS: ReadonlyArray<{ readonly id: IntegrationId; readonly label: string }> = [
  { id: CURRENT_INTEGRATION_TARGET.id, label: CURRENT_INTEGRATION_TARGET.label },
];

function ExportIntegrationDialog({
  open,
  onOpenChange,
  tags,
  totalTags,
  enabledProtocols,
  selectedAsset,
}: ExportIntegrationDialogProps) {
  const [integration, setIntegration] = useState<IntegrationId>("litmus-edge");
  const [deviceName, setDeviceName] = useState("");
  const [selectedProtocol, setSelectedProtocol] = useState<string>("");

  const deviceNameRef = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setIntegration(CURRENT_INTEGRATION_TARGET.id);
      setDeviceName(selectedAsset ?? "");
      setSelectedProtocol(enabledProtocols.find((protocol) => protocol !== "sparkplug") ?? "");
      setTimeout(() => deviceNameRef.current?.focus(), 80);
    }
    wasOpen.current = open;
  }, [open, enabledProtocols, selectedAsset]);

  const isLitmusEdgeReady = deviceName.trim() !== "" && selectedProtocol !== "";
  const canDownload = integration === CURRENT_INTEGRATION_TARGET.id ? isLitmusEdgeReady : false;

  const handleDownload = useCallback(() => {
    if (integration === CURRENT_INTEGRATION_TARGET.id) {
      const csv = generateLeCsv(tags, deviceName.trim(), [selectedProtocol]);
      const blob = new Blob([csv], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${deviceName.trim()}-litmus-edge-tags.csv`;
      a.click();
      URL.revokeObjectURL(url);
      onOpenChange(false);
    }
  }, [integration, deviceName, tags, selectedProtocol, onOpenChange]);

  const isFiltered = tags.length < totalTags;

  const integrationSelectItems = useMemo(
    () => [
      ...ACTIVE_INTEGRATIONS.map((integration) => ({
        value: integration.id,
        label: integration.label,
      })),
      ...COMING_SOON_INTEGRATION_TARGETS.map((integration) => ({
        value: integration.id,
        label: integration.label,
      })),
    ],
    [],
  );

  const protocolSelectItems = useMemo(
    () =>
      enabledProtocols
        .filter((protocol) => protocol !== "sparkplug")
        .map((p) => ({
          value: p,
          label: PROTOCOL_LABELS[p] ?? p.toUpperCase(),
        })),
    [enabledProtocols],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Export for Integration</DialogTitle>
          <DialogDescription>
            {isFiltered
              ? `Exporting ${tags.length} of ${totalTags} tags based on current table filters.`
              : `Exporting all ${tags.length} tags. Use table filters to narrow scope.`}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-1">
          <div className="flex flex-col gap-1.5">
            <Label className="text-sm">Integration</Label>
            <Select
              value={integration}
              onValueChange={(v) => v && setIntegration(v as IntegrationId)}
              items={integrationSelectItems}
            >
              <SelectTrigger className="w-full text-sm">
                <SelectValue placeholder="Select integration" />
              </SelectTrigger>
              <SelectContent>
                {ACTIVE_INTEGRATIONS.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
                {COMING_SOON_INTEGRATION_TARGETS.map((integration) => (
                  <SelectItem key={integration.id} value={integration.id} disabled>
                    {integration.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {integration === CURRENT_INTEGRATION_TARGET.id && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="device-name" className="text-sm">
                  Device name <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="device-name"
                  ref={deviceNameRef}
                  placeholder="e.g. smart_factory_cnc_001"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && canDownload && handleDownload()}
                  className="font-mono text-sm"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label className="text-sm">Protocol</Label>
                <Select
                  value={selectedProtocol || undefined}
                  onValueChange={(v) => v && setSelectedProtocol(v)}
                  items={protocolSelectItems}
                >
                  <SelectTrigger className="w-full text-sm">
                    <SelectValue placeholder="Select a protocol" />
                  </SelectTrigger>
                  <SelectContent>
                    {enabledProtocols
                      .filter((protocol) => protocol !== "sparkplug")
                      .map((p) => (
                        <SelectItem key={p} value={p}>
                          {PROTOCOL_LABELS[p] ?? p.toUpperCase()}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" className="gap-1.5" disabled={!canDownload} onClick={handleDownload}>
            <DownloadIcon className="size-3.5" />
            Download CSV
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { ExportIntegrationDialog };
