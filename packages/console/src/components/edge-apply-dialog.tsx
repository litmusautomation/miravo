import type { IntegrationCleanupInstances, Manifest, ProtocolName } from "@miravo/shared";
import { useQuery } from "@tanstack/react-query";
import { RocketIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { ApplyConfirmAdvanced, toggleScopeSelection } from "@/components/apply-confirm-advanced";
import { DetailRow } from "@/components/apply-confirm-dialog";
import {
  LE_APPLY_SCOPES,
  LE_CLEANUP_SCOPES,
  type LEScope,
  LITMUS_EDGE_API_TOOLTIP,
} from "@/components/apply-confirm-options";
import {
  ExposedPortsFields,
  mergePortInputs,
  PORT_PROTOCOLS,
  type PortInputs,
  toPortInputs,
} from "@/components/exposed-ports-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { IntegrationStreamApi } from "@/hooks/use-integration-stream";
import { AdminRoutes, fetchJSON } from "@/lib/api";
import { getErrorDescription, getErrorMessage } from "@/lib/get-error-message";
import {
  type LETarget,
  postIntegrationCleanupPlan,
  postIntegrationPlan,
} from "@/lib/integration-api";
import {
  buildApplyRequest,
  buildCleanupRequest,
  type IntegrationSubject,
} from "@/lib/integration-apply-requests";
import { countPlanChanges } from "@/lib/integration-plan-summary";
import { queryKeys } from "@/lib/query-keys";
import { SOURCE_HOST_MIRAVO_DESCRIPTION, SOURCE_HOST_MIRAVO_LABEL } from "@/lib/source-host-miravo";
import { PlanPreview, PlanPreviewSkeleton } from "@/pages/integrations-plan-table";
import { useEngineStore } from "@/stores/engine-store";

type EdgeAction = "apply" | "cleanup";

interface EdgeApplyDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly action: EdgeAction;
  readonly subject: IntegrationSubject;
  readonly label: string;
  readonly target: LETarget;
  readonly stream: IntegrationStreamApi;
}

const PROTOCOL_LABELS: Record<ProtocolName, string> = {
  modbus: "Modbus",
  opcua: "OPC UA",
  mqtt: "MQTT",
  sparkplug: "Sparkplug B",
  s7: "Siemens S7",
};
const PROTOCOL_ITEMS = PORT_PROTOCOLS.map((p) => ({ value: p, label: PROTOCOL_LABELS[p] }));

function exposedProtocol(
  manifest: Manifest | undefined,
  assetId: string,
): ProtocolName | undefined {
  const exposed = new Set(
    manifest?.tags
      .filter((tag) => tag.asset === assetId)
      .flatMap((tag) => Object.keys(tag.protocols)),
  );
  return PORT_PROTOCOLS.find((protocol) => exposed.has(protocol));
}

function EdgeApplyDialog({
  open,
  onOpenChange,
  action,
  subject,
  label,
  target,
  stream,
}: EdgeApplyDialogProps) {
  const isApply = action === "apply";
  const scopeOptions = isApply ? LE_APPLY_SCOPES : LE_CLEANUP_SCOPES;
  const [scope, setScope] = useState<Set<LEScope>>(new Set(scopeOptions));
  const [ifUnmanaged, setIfUnmanaged] = useState<"fail" | "skip">("fail");
  const [instances, setInstances] = useState<IntegrationCleanupInstances>("this");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [portsOpen, setPortsOpen] = useState(Object.keys(target.exposedPorts ?? {}).length > 0);
  const [portInputs, setPortInputs] = useState<PortInputs>(toPortInputs(target.exposedPorts));
  const assetCount = useEngineStore((s) => s.assetCount);
  const manifestQuery = useQuery({
    queryKey: queryKeys.tags.manifest(assetCount),
    queryFn: () => fetchJSON<Manifest>("/manifest", AdminRoutes.manifest),
    enabled: open && subject.kind === "asset",
  });
  const [chosenProtocol, setProtocol] = useState<ProtocolName | null>(null);
  const protocol =
    subject.kind === "asset"
      ? (chosenProtocol ?? exposedProtocol(manifestQuery.data, subject.assetId) ?? subject.protocol)
      : (PORT_PROTOCOLS[0] ?? "modbus");

  const resolved: IntegrationSubject =
    subject.kind === "asset" ? { kind: "asset", assetId: subject.assetId, protocol } : subject;
  const protocols = subject.kind === "asset" ? [protocol] : PORT_PROTOCOLS;
  const exposedPorts = isApply ? mergePortInputs(target.exposedPorts, portInputs, protocols) : {};
  const ordered = scopeOptions.filter((s) => scope.has(s));
  const ready = ordered.length > 0 && exposedPorts !== null;
  const result = {
    scope: ordered,
    ifUnmanaged,
    ...(isApply && exposedPorts ? { exposedPorts } : {}),
    instances,
  };
  const applyRequest = buildApplyRequest({ targetId: target.id, subject: resolved, result });
  const cleanupRequest = buildCleanupRequest({ targetId: target.id, subject: resolved, result });

  const planQuery = useQuery({
    queryKey: queryKeys.integrations.plan(
      action,
      JSON.stringify(isApply ? applyRequest : cleanupRequest),
    ),
    // TanStack aborts the in-flight request through `signal` when the options (key) change or the dialog closes.
    queryFn: ({ signal }) =>
      isApply
        ? postIntegrationPlan(applyRequest, { signal })
        : postIntegrationCleanupPlan(cleanupRequest, { signal }),
    enabled: open && ready && (subject.kind !== "asset" || !manifestQuery.isPending),
    retry: false,
    gcTime: 0,
  });

  const running = stream.status === "running";

  const confirm = () => {
    if (!ready) return;
    if (stream.operation && stream.status !== "running") stream.reset();
    if (isApply) stream.startApply(applyRequest);
    else stream.startCleanup(cleanupRequest);
    onOpenChange(false);
  };

  const plan = planQuery.data?.plan;
  const changeCount = plan ? countPlanChanges(plan.entries) : null;
  let confirmLabel: string;
  if (isApply) {
    if (changeCount === null) confirmLabel = "Apply";
    else if (changeCount === 0) confirmLabel = "Re-apply anyway";
    else confirmLabel = `Apply ${changeCount} ${changeCount === 1 ? "change" : "changes"}`;
  } else if (changeCount) {
    confirmLabel = `Clean up ${changeCount} ${changeCount === 1 ? "resource" : "resources"}`;
  } else {
    confirmLabel = "Clean up";
  }

  const planError = planQuery.error
    ? [getErrorMessage(planQuery.error, "Plan failed"), getErrorDescription(planQuery.error)]
        .filter(Boolean)
        .join(" ")
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton
        className="flex max-h-[90vh] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      >
        <div className="shrink-0 border-b border-border/60 px-5 pb-3 pt-5">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold leading-snug">
            {isApply ? (
              <RocketIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
            ) : (
              <Trash2Icon className="size-3.5 shrink-0 text-destructive" aria-hidden />
            )}
            {isApply ? "Apply" : "Clean up"} {label} {isApply ? "to" : "from"} {target.label}
          </DialogTitle>
          <DialogDescription className="mt-1 font-mono text-[11px] text-muted-foreground">
            {target.hostname}
            {isApply ? <span className="font-sans"> · reaches Miravo at </span> : null}
            {isApply ? target.sourceHostname : null}
          </DialogDescription>
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-3">
          <div className="flex min-w-0 flex-col gap-4">
            {isApply && subject.kind === "asset" ? (
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-medium text-muted-foreground">Protocol</span>
                <Select
                  value={protocol}
                  onValueChange={(v) => v && setProtocol(v as ProtocolName)}
                  items={PROTOCOL_ITEMS}
                >
                  <SelectTrigger size="sm" className="w-32" aria-label="Protocol">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} align="start">
                    {PROTOCOL_ITEMS.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            {!ready ? (
              <p className="text-[11px] text-destructive">
                {ordered.length === 0
                  ? "Select at least one scope under Advanced."
                  : "Fix the invalid host port under Advanced."}
              </p>
            ) : planError ? (
              <div role="alert" className="flex flex-col items-start gap-2 text-xs">
                <p className="text-destructive">Dry run failed: {planError}</p>
                <Button size="sm" variant="outline" onClick={() => void planQuery.refetch()}>
                  Retry dry run
                </Button>
              </div>
            ) : plan ? (
              <PlanPreview plan={plan} planKind={action} />
            ) : (
              <PlanPreviewSkeleton />
            )}

            <div className="flex flex-col gap-2">
              <ApplyConfirmAdvanced
                open={advancedOpen}
                onOpenChange={setAdvancedOpen}
                isApply={isApply}
                scopeOptions={scopeOptions}
                scope={scope}
                onToggleScope={(key) => setScope((prev) => toggleScopeSelection(prev, key))}
                ifUnmanaged={ifUnmanaged}
                onIfUnmanagedChange={setIfUnmanaged}
                instances={instances}
                onInstancesChange={setInstances}
              />
              {advancedOpen ? (
                <dl className="flex flex-col gap-0 text-xs leading-snug">
                  <DetailRow label="Litmus Edge API" help={LITMUS_EDGE_API_TOOLTIP} mono>
                    {target.hostname}
                  </DetailRow>
                  <DetailRow
                    label={SOURCE_HOST_MIRAVO_LABEL}
                    help={SOURCE_HOST_MIRAVO_DESCRIPTION}
                    mono
                  >
                    {target.sourceHostname}
                  </DetailRow>
                  {isApply ? (
                    <div className="border-b border-border/35 py-2.5">
                      <ExposedPortsFields
                        open={portsOpen}
                        onOpenChange={setPortsOpen}
                        protocols={protocols}
                        values={portInputs}
                        onChange={setPortInputs}
                        hint="Enter the host port Litmus Edge should dial. Leave blank to use Miravo's own port. Saved for this target."
                      />
                    </div>
                  ) : null}
                </dl>
              ) : null}
            </div>
          </div>
        </div>

        <DialogFooter className="mx-0 mb-0 shrink-0 flex flex-col gap-2 border-t border-border/60 px-5 py-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={isApply ? "default" : "destructive"}
            onClick={confirm}
            disabled={!ready || running}
          >
            {isApply ? (
              <RocketIcon className="size-3" aria-hidden />
            ) : (
              <Trash2Icon className="size-3" aria-hidden />
            )}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export type { EdgeAction };
export { EdgeApplyDialog };
