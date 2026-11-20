import {
  ArrowRightIcon,
  CheckCircle2Icon,
  Clock3Icon,
  PencilIcon,
  PlusIcon,
  ServerIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XCircleIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type React from "react";
import { useState } from "react";
import { toast } from "sonner";
import { TargetEditorDialog } from "@/components/target-editor-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format";
import { getErrorMessage } from "@/lib/get-error-message";
import type { IntegrationOperationRecord, LETarget } from "@/lib/integration-api";
import { createTarget, deleteTarget, updateTarget } from "@/lib/integration-api";
import {
  CURRENT_INTEGRATION_TARGET,
  INTEGRATION_TARGETS,
  type IntegrationTargetId,
} from "@/lib/integration-targets";
import { useLeEnvConnectionTest } from "@/lib/use-le-env-connection-test";
import {
  IntegrationsNoTargetsAddTargetButton,
  IntegrationsNoTargetsDefaultDescription,
  IntegrationsNoTargetsPlaceholder,
} from "./integrations-no-targets-placeholder";

function integrationLabel(integrationId: string): string {
  return (
    INTEGRATION_TARGETS.find((integration) => integration.id === integrationId)?.label ??
    integrationId
  );
}

function getStatusColor(lastOp: IntegrationOperationRecord | undefined): string {
  if (!lastOp) return "var(--tooltip-border)";
  switch (lastOp.status) {
    case "success":
      return "var(--success)";
    case "partial":
    case "blocked":
      return "var(--warning)";
    case "noop":
      return "var(--muted-foreground)";
    case "failed":
      return "var(--destructive)";
  }
}

function MiniStatusIcon({ status }: { readonly status: IntegrationOperationRecord["status"] }) {
  switch (status) {
    case "success":
      return <CheckCircle2Icon className="size-3 text-success" />;
    case "partial":
    case "blocked":
      return <TriangleAlertIcon className="size-3 text-warning" />;
    case "noop":
      return <Clock3Icon className="size-3 text-muted-foreground" />;
    case "failed":
      return <XCircleIcon className="size-3 text-destructive" />;
  }
}

function TargetCard({
  target,
  lastOp,
  onEdit,
  onDelete,
}: {
  readonly target: LETarget;
  readonly lastOp: IntegrationOperationRecord | undefined;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
}) {
  const statusColor = getStatusColor(lastOp);

  return (
    <div
      className="env-orbital relative overflow-hidden border"
      style={{ "--_status": statusColor } as React.CSSProperties}
    >
      <div className="relative z-10 px-4 pt-3.5 pb-3">
        <p className="font-heading text-[13px] font-semibold leading-tight tracking-tight text-foreground">
          {target.label}
        </p>
      </div>

      <div className="relative z-10 px-4 py-0.5">
        <p className="font-mono text-xs tracking-tight text-muted-foreground">{target.hostname}</p>
      </div>

      <div className="relative z-10 mx-4 mb-3 flex items-center gap-2">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {target.sourceHostname}
        </span>
        <div className="env-orbital-path min-w-6 flex-1" />
        <ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
      </div>

      <div className="relative z-10 flex items-center gap-2 border-t border-border/30 px-3 py-1.5">
        <span className="flex shrink-0 items-center gap-1.5 rounded-full border border-border/40 px-2 py-0.5">
          <span className="protocol-card-live-dot size-[5px]" />
          <span className="text-[11px] font-medium tracking-wide text-muted-foreground">
            {integrationLabel(target.integrationId)}
          </span>
        </span>
        {lastOp && (
          <span className="flex min-w-0 items-center gap-1 truncate text-[11px] text-muted-foreground">
            <MiniStatusIcon status={lastOp.status} />
            {lastOp.operationType === "apply" ? "Applied" : "Cleaned"}{" "}
            <time
              dateTime={new Date(lastOp.completedAt).toISOString()}
              title={formatAbsoluteTime(lastOp.completedAt)}
            >
              {formatRelativeTime(lastOp.completedAt)}
            </time>
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="Edit target" onClick={onEdit}>
            <PencilIcon className="size-3" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-destructive hover:text-destructive"
            aria-label="Delete target"
            onClick={onDelete}
          >
            <Trash2Icon className="size-3" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function AddTargetCard({ onClick }: { readonly onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="env-orbital group h-full w-full flex flex-col items-center justify-center gap-2 border border-dashed py-10 text-muted-foreground transition-colors hover:border-primary/30 hover:text-primary"
      style={{ "--_status": "var(--tooltip-border)" } as React.CSSProperties}
    >
      <PlusIcon className="size-5 transition-transform group-hover:scale-110" />
      <span className="text-xs">Add Target</span>
    </button>
  );
}

function TargetsTab({
  targets,
  onMutate,
  lastOpByTarget,
}: {
  readonly targets: readonly LETarget[];
  readonly onMutate: () => void;
  readonly lastOpByTarget: ReadonlyMap<string, IntegrationOperationRecord>;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [integrationId, setIntegrationId] = useState<IntegrationTargetId>(
    CURRENT_INTEGRATION_TARGET.id,
  );
  const [form, setForm] = useState({ label: "", hostname: "", apiToken: "", sourceHostname: "" });
  const [saving, setSaving] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const { testing, runTest, cancelInFlight } = useLeEnvConnectionTest();
  const [deleteEntry, setDeleteEntry] = useState<LETarget | null>(null);

  const canTestConnection =
    integrationId === CURRENT_INTEGRATION_TARGET.id &&
    form.hostname.trim().length > 0 &&
    form.sourceHostname.trim().length > 0 &&
    (editingId !== null || form.apiToken.trim().length > 0);

  const openAdd = () => {
    setEditingId(null);
    setIntegrationId(CURRENT_INTEGRATION_TARGET.id);
    setForm({ label: "", hostname: "", apiToken: "", sourceHostname: "" });
    setShowToken(false);
    setDialogOpen(true);
  };

  const openEdit = (target: LETarget) => {
    setEditingId(target.id);
    const resolvedIntegration = INTEGRATION_TARGETS.some(
      (integration) => integration.id === target.integrationId,
    )
      ? (target.integrationId as IntegrationTargetId)
      : CURRENT_INTEGRATION_TARGET.id;
    setIntegrationId(resolvedIntegration);
    setForm({
      label: target.label,
      hostname: target.hostname,
      apiToken: "",
      sourceHostname: target.sourceHostname,
    });
    setShowToken(false);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (integrationId !== CURRENT_INTEGRATION_TARGET.id) {
      toast.error(`${integrationLabel(integrationId)} target setup is coming soon.`);
      return;
    }
    if (!form.label || !form.hostname || !form.sourceHostname) {
      toast.error("Label, hostname, and source host are required.");
      return;
    }
    if (!editingId && !form.apiToken) {
      toast.error("API token is required for new targets.");
      return;
    }
    setSaving(true);
    try {
      if (editingId) {
        await updateTarget(editingId, {
          integrationId: integrationId,
          label: form.label,
          hostname: form.hostname,
          sourceHostname: form.sourceHostname,
          ...(form.apiToken ? { apiToken: form.apiToken } : {}),
        });
        toast.success("Target updated.");
      } else {
        await createTarget({ ...form, integrationId: integrationId });
        toast.success("Target added.");
      }
      setDialogOpen(false);
      onMutate();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to save target."));
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = () => {
    if (!canTestConnection) return;
    void runTest({
      ...(editingId ? { targetId: editingId } : {}),
      hostname: form.hostname.trim(),
      sourceHostname: form.sourceHostname.trim(),
      ...(form.apiToken.trim() ? { apiToken: form.apiToken.trim() } : {}),
    });
  };

  const handleRemove = async () => {
    if (!deleteEntry) return;
    const id = deleteEntry.id;
    setDeleteEntry(null);
    try {
      await deleteTarget(id);
      toast.success("Target removed.");
      onMutate();
    } catch (err) {
      toast.error(getErrorMessage(err, "Failed to remove target."));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="flex h-5 items-center text-xs font-medium leading-none uppercase tracking-wider text-muted-foreground">
            Integration Targets
          </h2>
          {targets.length > 0 ? (
            <Badge
              variant="secondary"
              className="relative -top-px h-5 shrink-0 px-1.5 py-0 font-mono text-[10px] leading-none tabular-nums"
            >
              {targets.length}
            </Badge>
          ) : null}
        </div>
        <Button size="sm" className="h-7 shrink-0 gap-1.5 text-xs" onClick={openAdd}>
          <PlusIcon className="size-3.5" /> Add Target
        </Button>
      </div>

      {targets.length === 0 ? (
        <IntegrationsNoTargetsPlaceholder
          titleId="integrations-targets-empty-title"
          frameIcon={<ServerIcon className="size-6 text-muted-foreground/45" aria-hidden />}
          description={<IntegrationsNoTargetsDefaultDescription />}
        >
          <IntegrationsNoTargetsAddTargetButton onClick={openAdd} />
        </IntegrationsNoTargetsPlaceholder>
      ) : (
        <div className="grid grid-cols-1 gap-3 @2xl/main:grid-cols-2 @5xl/main:grid-cols-3">
          <AnimatePresence>
            {targets.map((target, i) => (
              <motion.div
                key={target.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
                transition={{ type: "spring", stiffness: 380, damping: 30, delay: i * 0.04 }}
              >
                <TargetCard
                  target={target}
                  lastOp={lastOpByTarget.get(target.id)}
                  onEdit={() => openEdit(target)}
                  onDelete={() => setDeleteEntry(target)}
                />
              </motion.div>
            ))}
            <motion.div
              key="add-card"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                type: "spring",
                stiffness: 380,
                damping: 30,
                delay: targets.length * 0.04,
              }}
            >
              <AddTargetCard onClick={openAdd} />
            </motion.div>
          </AnimatePresence>
        </div>
      )}

      <TargetEditorDialog
        open={dialogOpen}
        editing={editingId !== null}
        integrationId={integrationId}
        form={form}
        showToken={showToken}
        saving={saving}
        testing={testing}
        canTestConnection={canTestConnection}
        onOpenChange={setDialogOpen}
        onIntegrationChange={setIntegrationId}
        onFormChange={setForm}
        onShowTokenChange={setShowToken}
        onSave={() => void handleSave()}
        onTestConnection={handleTestConnection}
        onCancelInFlight={cancelInFlight}
      />

      <Dialog open={deleteEntry !== null} onOpenChange={(open) => !open && setDeleteEntry(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove Target</DialogTitle>
            <DialogDescription>
              Remove &ldquo;{deleteEntry?.label}&rdquo;? This only deletes the saved credentials —
              it does not affect resources on the target integration.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteEntry(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleRemove}>
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export { TargetsTab };
